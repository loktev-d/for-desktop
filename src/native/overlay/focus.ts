import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { visibilityHelperPath } from "../visibility";

// Watch only during calls with detected games. An unknown focus state hides
// the overlay until the helper confirms that a game is in front.
export function createFocusWatcher(changed: () => void) {
  let child: ChildProcessWithoutNullStreams | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let key = "";
  let focused = false;

  function stop() {
    clearTimeout(retry);
    key = "";
    focused = false;
    const previous = child;
    child = undefined;
    previous?.kill();
  }

  function watch(pids: number[]) {
    const next = pids.join(",");
    if (key === next) return;
    stop();
    if (!next) return;
    key = next;
    const proc = spawn(
      visibilityHelperPath(),
      ["--foreground", ...pids.map(String)],
      { windowsHide: true },
    );
    child = proc;
    const failed = () => {
      if (child !== proc) return;
      child = undefined;
      focused = false;
      retry = setTimeout(() => {
        key = "";
        changed();
      }, 5000);
      changed();
    };
    proc.on("error", failed);
    proc.on("exit", failed);
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (child !== proc) return;
      const active = line === "true";
      if (active === focused) return;
      focused = active;
      changed();
    });
  }
  return { watch, stop, active: () => focused };
}
