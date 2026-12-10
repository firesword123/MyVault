export function escapeHtml(content: string) {
  return content
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function isSafeUrl(value: string) {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.startsWith("http://") ||
    normalized.startsWith("https://") ||
    normalized.startsWith("mailto:") ||
    normalized.startsWith("tel:") ||
    normalized.startsWith("#") ||
    normalized.startsWith("/")
  );
}

function sanitizeStyleAttribute(value: string) {
  const allowedProperties = new Set(["font-weight", "font-style", "text-decoration", "text-align"]);
  const allowedAlignments = new Set(["left", "center", "right"]);

  return value
    .split(";")
    .map((declaration) => declaration.trim())
    .filter(Boolean)
    .map((declaration) => {
      const [property, ...rest] = declaration.split(":");
      if (!property || !rest.length) return null;
      const normalizedProperty = property.trim().toLowerCase();
      const normalizedValue = rest.join(":").trim();
      const lowerValue = normalizedValue.toLowerCase();
      if (!allowedProperties.has(normalizedProperty)) return null;
      if (normalizedProperty === "text-align" && !allowedAlignments.has(lowerValue)) return null;
      if (
        !normalizedValue ||
        lowerValue.includes("url(") ||
        lowerValue.includes("expression(") ||
        lowerValue.includes("@import")
      ) {
        return null;
      }
      return `${normalizedProperty}: ${normalizedValue}`;
    })
    .filter((declaration): declaration is string => Boolean(declaration))
    .join("; ");
}

export function sanitizeEditorHtml(content: string) {
  const template = document.createElement("template");
  template.innerHTML = content;

  const allowedTags = new Set([
    "A",
    "B",
    "BLOCKQUOTE",
    "BR",
    "CODE",
    "DEL",
    "DIV",
    "EM",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "HR",
    "I",
    "LI",
    "OL",
    "P",
    "PRE",
    "S",
    "SPAN",
    "STRONG",
    "TABLE",
    "TBODY",
    "TD",
    "TFOOT",
    "TH",
    "THEAD",
    "TR",
    "U",
    "UL",
  ]);
  const dropWithContents = new Set(["IFRAME", "META", "OBJECT", "SCRIPT", "STYLE"]);

  function sanitizeNode(node: Node) {
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    const element = node as HTMLElement;
    const tagName = element.tagName;

    if (dropWithContents.has(tagName)) {
      element.remove();
      return;
    }

    if (!allowedTags.has(tagName)) {
      const fragment = document.createDocumentFragment();
      while (element.firstChild) {
        fragment.appendChild(element.firstChild);
      }
      element.replaceWith(fragment);
      Array.from(fragment.childNodes).forEach(sanitizeNode);
      return;
    }

    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value;
      if (name.startsWith("on")) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "style") {
        const sanitizedStyle = sanitizeStyleAttribute(value);
        if (sanitizedStyle) {
          element.setAttribute("style", sanitizedStyle);
        } else {
          element.removeAttribute("style");
        }
        continue;
      }
      if (tagName === "A" && name === "href") {
        if (!isSafeUrl(value)) {
          element.removeAttribute("href");
        }
        continue;
      }
      if ((tagName === "TD" || tagName === "TH") && (name === "colspan" || name === "rowspan")) {
        if (!/^\d+$/.test(value.trim())) {
          element.removeAttribute(attribute.name);
        }
        continue;
      }
      if (!["href", "rel", "target"].includes(name)) {
        element.removeAttribute(attribute.name);
      }
    }

    if (tagName === "A") {
      element.setAttribute("rel", "noopener noreferrer");
      const href = element.getAttribute("href");
      if (href && /^https?:/i.test(href)) {
        element.setAttribute("target", "_blank");
      } else {
        element.removeAttribute("target");
      }
    }

    Array.from(element.childNodes).forEach(sanitizeNode);
  }

  Array.from(template.content.childNodes).forEach(sanitizeNode);
  return template.innerHTML;
}

export function toEditorHtml(content: string) {
  if (!content.trim()) return "";
  if (/<[a-z][\s\S]*>/i.test(content)) return sanitizeEditorHtml(content);

  return escapeHtml(content)
    .split(/\n{2,}/)
    .map((block: string) => `<p>${block.replace(/\n/g, "<br>")}</p>`)
    .join("");
}
