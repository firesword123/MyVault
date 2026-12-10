import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import type { LocaleMessages } from "./i18n";
import { errorMessageFrom } from "./utils";

export function useAppUpdater(messages: LocaleMessages) {
  const [version, setVersion] = useState("Resolving...");
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getVersion().then(
      (resolved) => setVersion(`v${resolved}`),
      () => undefined,
    );
  }, []);

  useEffect(() => {
    setStatus((current) => current || messages.updateIdleLabel);
  }, [messages]);

  async function runAction() {
    if (busy) return;

    if (availableUpdate) {
      setBusy(true);
      setStatus(messages.updateInstallingLabel.replace("{version}", `v${availableUpdate.version}`));
      try {
        await availableUpdate.downloadAndInstall((event) => {
          if (event.event === "Started" || event.event === "Progress") {
            setStatus(messages.updateDownloadingLabel);
          } else if (event.event === "Finished") {
            setStatus(messages.updateRestartingLabel);
          }
        });
        await relaunch();
      } catch (error) {
        setStatus(`${messages.updateFailedLabel}: ${errorMessageFrom(error)}`);
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    setStatus(messages.updateCheckingLabel);
    try {
      const update = await check();
      if (update) {
        setAvailableUpdate(update);
        setStatus(messages.updateAvailableLabel.replace("{version}", `v${update.version}`));
      } else {
        setAvailableUpdate(null);
        setStatus(messages.updateUpToDateLabel);
      }
    } catch (error) {
      setStatus(`${messages.updateFailedLabel}: ${errorMessageFrom(error)}`);
    } finally {
      setBusy(false);
    }
  }

  return {
    version,
    status,
    busy,
    actionLabel: availableUpdate ? messages.updateInstallButton : messages.updateCheckButton,
    runAction,
  };
}
