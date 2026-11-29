import { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/**
 * Listens for an event the backend sends to this window (ARCHITECTURE.md 2.6).
 *
 * The backend decides which window an event is for and sends it there
 * (`emit_to`). A global `listen` does not honour that: it hears what is sent
 * to every other window too. So everything that is sent to one window is
 * heard through here, and each window sees its own. An event the backend
 * sends to all windows arrives here as well.
 */
export function listenInThisWindow<T>(
  event: string,
  listener: (payload: T) => void,
): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<T>(event, ({ payload }) => listener(payload));
}
