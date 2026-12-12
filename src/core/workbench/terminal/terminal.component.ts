import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  Signal,
  signal,
  untracked,
  ViewChild,
  ViewEncapsulation,
  viewChild,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { TerminalAutocompleteComponent } from "@cogno/core/session/autocomplete/terminal-autocomplete.component";
import { TerminalAutocompleteService } from "@cogno/core/session/autocomplete/terminal-autocomplete.service";
import { TerminalComposerComponent } from "@cogno/core/session/composer/terminal-composer.component";
import { TerminalComposerService } from "@cogno/core/session/composer/terminal-composer.service";
import { TerminalHistoryComponent } from "@cogno/core/session/history/terminal-history.component";
import { TerminalHistoryService } from "@cogno/core/session/history/terminal-history.service";
import { SessionHost, SessionRuntime } from "@cogno/core/session/host/session-host";
import { ActionFired } from "@cogno/core/workbench/bus/action.models";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { closesPane } from "@cogno/core/workbench/grid-list/+state/shell-end";
import { TerminalExitContract } from "@cogno/platform";
import { ContextMenuItem, ContextMenuOverlayService, IconComponent } from "@cogno/shared/ui";
import { map } from "rxjs";
import { SessionMenus } from "./+state/session-menus";
import { TerminalHeaderComponent } from "./header/terminal-header.component";
import { TerminalFileDropService } from "./terminal-file-drop.service";

/**
 * The pane's view of a session. The session itself - host, keybindings,
 * notifications, menus, dropdown services - is created and started by
 * PaneSessionManager
 * before this view exists and outlives it; this only attaches the machine
 * to its element, shows a failed start, and detaches on destroy.
 */
@Component({
  selector: "app-terminal",
  host: { "[class.reads-along]": "readsAlong()" },
  templateUrl: "./terminal.component.html",
  styleUrls: ["./terminal.component.scss"],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TerminalHeaderComponent,
    TerminalAutocompleteComponent,
    TerminalComposerComponent,
    TerminalHistoryComponent,
    IconComponent,
  ],
  encapsulation: ViewEncapsulation.None,
})
export class TerminalComponent implements AfterViewInit {
  @ViewChild("terminalContainer", { static: true }) terminalContainer!: ElementRef<HTMLDivElement>;

  isFocused: Signal<boolean | undefined>;
  isInFullScreenMode: Signal<boolean | undefined>;
  showScrollToBottomButton: Signal<boolean>;
  isWebglContextLost: Signal<boolean>;
  runtime: Signal<SessionRuntime>;

  /**
   * Whether the shell, while another Cogno shows it, can be read along here:
   * tried again each time it is taken over anew, not when the same takeover
   * is said again.
   */
  readonly canReadAlong = signal(true);
  /** Whether the shell is read along here: then the pane's own terminal is hidden under it. */
  readonly readsAlong = computed(
    () => this.runtime().status === "takenOver" && this.canReadAlong(),
  );
  /** The machine that shows the shell, while one does and says which. */
  readonly takenBy = computed(() => {
    const runtime = this.runtime();
    return runtime.status === "takenOver" ? runtime.takenBy : undefined;
  });
  /** Who reads along the shell this pane shows, in words; none when nobody does. */
  readonly readersText = computed(() => readersText(this.readers()));
  private readonly readers: Signal<readonly (string | undefined)[]>;
  private readonly readAlongScroll = viewChild<ElementRef<HTMLDivElement>>("readAlongScroll");
  private readonly readAlongTerminal = viewChild<ElementRef<HTMLDivElement>>("readAlongTerminal");

  constructor(
    destroyRef: DestroyRef,
    private menu: ContextMenuOverlayService,
    private bus: AppBus,
    private host: SessionHost,
    private menus: SessionMenus,
    private terminalAutocomplete: TerminalAutocompleteService,
    private terminalComposer: TerminalComposerService,
    private terminalHistory: TerminalHistoryService,
    private terminalFileDropService: TerminalFileDropService,
  ) {
    this.isFocused = toSignal(this.host.machine.isFocused$);
    this.isInFullScreenMode = toSignal(this.host.machine.isInFullScreenMode$);
    this.showScrollToBottomButton = toSignal(
      this.host.machine.scrolledLinesFromBottom$.pipe(
        map((scrolledLinesFromBottom) => scrolledLinesFromBottom > 20),
      ),
      { initialValue: false },
    );
    this.isWebglContextLost = toSignal(this.host.isWebglContextLost$, { initialValue: false });
    this.runtime = toSignal(this.host.runtime$, { initialValue: this.host.runtime });
    this.readers = toSignal(this.host.readers$, { initialValue: [] });
    // Every takeover counts, also one the view never got to see.
    let previous: SessionRuntime | undefined;
    const takeovers = this.host.runtime$.subscribe((runtime) => {
      if (isNewTakeover(previous, runtime)) this.canReadAlong.set(true);
      previous = runtime;
    });
    destroyRef.onDestroy(() => {
      takeovers.unsubscribe();
      // The view goes, the session stays: closing is PaneSessionManager's decision.
      this.host.detach();
    });
    // Opened while it is shown, closed with it: the shell came back, ended, or the view went.
    effect((onCleanup) => {
      const terminal = this.readAlongTerminal()?.nativeElement;
      const scroll = this.readAlongScroll()?.nativeElement;
      if (!terminal || !scroll) return;
      // Untracked: what it reads on the way must not open it anew.
      const readAlong = untracked(() =>
        this.host.readAlong(terminal, {
          onUnavailable: () => this.canReadAlong.set(false),
          onFailed: (error) => {
            ErrorReporter.reportException({
              error,
              handled: true,
              source: "TerminalComponent",
              context: { operation: "readAlong", terminalId: this.host.terminalId },
            });
            this.canReadAlong.set(false);
          },
          // What is left says who uses the shell, and offers to take it over.
          onStopped: () => this.canReadAlong.set(false),
        }),
      );
      // What grows below is followed, as long as the user stays at the
      // bottom. Heard outside the template: scrolling changes no view.
      let follows = true;
      const scrolled = () => {
        follows = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 2;
      };
      scroll.addEventListener("scroll", scrolled, { passive: true });
      const follow = new ResizeObserver(() => {
        if (follows) scroll.scrollTop = scroll.scrollHeight;
      });
      follow.observe(terminal);
      onCleanup(() => {
        follow.disconnect();
        scroll.removeEventListener("scroll", scrolled);
        readAlong.dispose();
      });
    });
  }

  stopReadAlong(): void {
    this.host.stopReadAlong();
  }

  ngAfterViewInit(): void {
    const container = this.terminalContainer.nativeElement;
    this.terminalAutocomplete.setHostElement(container);
    this.terminalComposer.setHostElement(container);
    this.terminalHistory.setHostElement(container);
    this.host.attach(container);
    this.terminalFileDropService.initialize(container);
  }

  onContextMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    this.host.focus();
    const items: ContextMenuItem[] = this.menus.buildContextMenu();
    this.menu.openAtPoint(event, { items });
  }

  focus(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    this.host.focus();
  }

  scrollToBottom(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.host.scrollToBottom();
  }

  /** How the shell ended, when the user did not end it: the pane stays and says so. */
  readonly endedWithoutUser: Signal<TerminalExitContract | undefined> = computed(() => {
    const { status, exit } = this.runtime();
    return status === "exited" && exit && !closesPane(exit) ? exit : undefined;
  });

  /** Whether the shell runs on this machine, where Cogno can start a new one. */
  readonly runsOnThisMachine = this.host.runsOnThisMachine;

  /** The shell did not start, or ended without the user: try again with the same profile. */
  retry(): void {
    this.host.retry();
  }

  /** Another Cogno shows the shell: show it here again. */
  reattach(): void {
    const terminalId = this.host.terminalId;
    if (!terminalId) return;
    this.bus.publish({ type: "ReattachTerminal", payload: terminalId });
  }

  /** The shell did not start, ended, or is shown elsewhere: give the pane up. */
  closeAfterFailure(): void {
    const terminalId = this.host.terminalId;
    if (!terminalId) return;
    this.bus.publish(ActionFired.create("close_terminal", undefined, undefined, terminalId));
  }
}

/**
 * Whether `runtime` is a takeover that `previous` was not: the shell was
 * not taken over before, or by another one.
 */
function isNewTakeover(previous: SessionRuntime | undefined, runtime: SessionRuntime): boolean {
  if (runtime.status !== "takenOver") return false;
  return previous?.status !== "takenOver" || previous.takenBy !== runtime.takenBy;
}

/** Who reads along, as the pane says it: by name, an unnamed one as another Cogno. */
export function readersText(readers: readonly (string | undefined)[]): string | undefined {
  const names = [...new Set(readers.map((name) => name || "Another Cogno"))];
  if (names.length === 0) return undefined;
  if (names.length === 1) return `${names[0]} reads along`;
  if (names.length === 2) return `${names[0]} and ${names[1]} read along`;
  return `${names[0]} and ${names.length - 1} others read along`;
}
