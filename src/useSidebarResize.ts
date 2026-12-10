import { type MouseEvent as ReactMouseEvent, useEffect, useRef, useState } from "react";

export function useSidebarResize(initialWidth: number, railWidth: number, minWidth = 170, maxWidth = 400) {
  const [width, setWidth] = useState(initialWidth);
  const [active, setActive] = useState(false);
  const resizingRef = useRef(false);

  useEffect(() => {
    function handleMouseMove(event: MouseEvent) {
      if (!resizingRef.current) return;
      const nextWidth = Math.min(Math.max(event.clientX - railWidth, minWidth), maxWidth);
      setWidth(nextWidth);
    }

    function handleMouseUp() {
      resizingRef.current = false;
      setActive(false);
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [railWidth, minWidth, maxWidth]);

  function startResize(event: ReactMouseEvent) {
    if (event.button !== 0) return;
    resizingRef.current = true;
    setActive(true);
  }

  return { width, active, startResize };
}
