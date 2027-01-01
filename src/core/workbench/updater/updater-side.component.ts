import { ChangeDetectionStrategy, Component, computed, Signal } from "@angular/core";
import { ActionFired } from "@cogno/core/workbench/bus/action.models";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { Opener } from "@cogno/platform/opener";
import { Paths } from "@cogno/platform/path";
import { UpdaterState } from "@cogno/platform/updater";
import { DialogService, ProgressBarComponent } from "@cogno/shared/ui";
import { ThirdPartyLicensesDialogComponent } from "./third-party-licenses-dialog.component";
import { UpdaterService } from "./updater.service";

/** What changed in each version, the newest first. */
const CHANGES_URL = "https://cogno.rocks/docs/changes/";

/**
 * Which version runs, whether a newer one waits, and the one thing to do about
 * it. What is new in it stands on the website, where it may be as long as it is.
 */
@Component({
  selector: "app-updater-side",
  standalone: true,
  imports: [ProgressBarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="about">
      <svg
        class="about__logo"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="78 40 1103 299"
        role="img"
        aria-label="Cogno"
      >
        <path d="M232 104 L245 82" stroke="currentColor" stroke-width="28" stroke-linecap="round"></path>
        <circle cx="252" cy="69" r="24" fill="currentColor"></circle>
        <path d="M84 226 C 76 150, 146 90, 226 94 C 308 98, 336 166, 322 238 C 308 306, 236 330, 170 322 C 112 314, 90 284, 84 226 Z" fill="currentColor"></path>
        <path d="M136.8 194.0 L182.8 226.0 L136.8 258.0" fill="none" stroke="var(--background-color)" stroke-width="27.5" stroke-linecap="round" stroke-linejoin="round"></path>
        <circle cx="262.2" cy="226" r="32.0" fill="var(--color-yellow)"></circle>
        <path transform="translate(372 275.0) scale(0.2413)" d="M338 4Q258 4 195.5 -32.5Q133 -69 97.5 -131.5Q62 -194 62 -273Q62 -354 97.0 -417.0Q132 -480 193.0 -515.5Q254 -551 333 -551Q392 -551 441.0 -528.5Q490 -506 529 -461Q543 -445 539.0 -428.0Q535 -411 517 -398Q503 -388 486.0 -391.5Q469 -395 455 -409Q406 -461 333 -461Q282 -461 243.0 -437.5Q204 -414 182.0 -372.0Q160 -330 160 -273Q160 -219 182.5 -177.0Q205 -135 245.0 -110.5Q285 -86 338 -86Q373 -86 399.5 -94.5Q426 -103 448 -121Q464 -134 481.0 -135.5Q498 -137 511 -126Q528 -112 530.0 -94.5Q532 -77 518 -63Q446 4 338 4ZM939 4Q858 4 796.0 -31.5Q734 -67 698.5 -129.5Q663 -192 663 -273Q663 -355 698.5 -417.5Q734 -480 796.0 -515.5Q858 -551 939 -551Q1019 -551 1081.0 -515.5Q1143 -480 1178.5 -417.5Q1214 -355 1214 -273Q1214 -192 1179.0 -129.5Q1144 -67 1082.0 -31.5Q1020 4 939 4ZM939 -86Q991 -86 1031.0 -110.0Q1071 -134 1093.5 -176.0Q1116 -218 1116 -273Q1116 -328 1093.5 -370.5Q1071 -413 1031.0 -437.0Q991 -461 939 -461Q887 -461 847.0 -437.0Q807 -413 784.0 -370.5Q761 -328 761 -273Q761 -218 784.0 -176.0Q807 -134 847.0 -110.0Q887 -86 939 -86ZM1594 4Q1519 4 1461.5 -31.5Q1404 -67 1371.0 -129.5Q1338 -192 1338 -273Q1338 -355 1373.5 -417.5Q1409 -480 1471.0 -515.5Q1533 -551 1614 -551Q1694 -551 1756.0 -515.5Q1818 -480 1853.5 -417.5Q1889 -355 1889 -273H1830Q1830 -192 1799.5 -129.5Q1769 -67 1716.0 -31.5Q1663 4 1594 4ZM1612 227Q1541 227 1479.0 199.0Q1417 171 1374 117Q1361 100 1364.5 82.0Q1368 64 1384 53Q1402 41 1421.5 45.0Q1441 49 1453 65Q1480 99 1521.0 118.0Q1562 137 1614 137Q1662 137 1702.5 114.0Q1743 91 1767.0 46.0Q1791 1 1791 -64V-206L1824 -294L1889 -273V-57Q1889 22 1854.0 86.5Q1819 151 1756.5 189.0Q1694 227 1612 227ZM1614 -86Q1666 -86 1706.0 -110.0Q1746 -134 1768.5 -176.0Q1791 -218 1791 -273Q1791 -328 1768.5 -370.5Q1746 -413 1706.0 -437.0Q1666 -461 1614 -461Q1562 -461 1522.0 -437.0Q1482 -413 1459.0 -370.5Q1436 -328 1436 -273Q1436 -218 1459.0 -176.0Q1482 -134 1522.0 -110.0Q1562 -86 1614 -86ZM2503 1Q2481 1 2466.5 -13.5Q2452 -28 2452 -50V-296Q2452 -353 2431.0 -389.0Q2410 -425 2374.5 -442.5Q2339 -460 2293 -460Q2251 -460 2217.0 -443.0Q2183 -426 2163.0 -397.5Q2143 -369 2143 -332H2080Q2080 -395 2110.5 -444.5Q2141 -494 2194.0 -523.0Q2247 -552 2313 -552Q2382 -552 2436.5 -522.5Q2491 -493 2522.5 -436.0Q2554 -379 2554 -296V-50Q2554 -28 2539.5 -13.5Q2525 1 2503 1ZM2092 1Q2070 1 2055.5 -13.5Q2041 -28 2041 -50V-496Q2041 -519 2055.5 -533.0Q2070 -547 2092 -547Q2115 -547 2129.0 -533.0Q2143 -519 2143 -496V-50Q2143 -28 2129.0 -13.5Q2115 1 2092 1ZM2971 4Q2890 4 2828.0 -31.5Q2766 -67 2730.5 -129.5Q2695 -192 2695 -273Q2695 -355 2730.5 -417.5Q2766 -480 2828.0 -515.5Q2890 -551 2971 -551Q3051 -551 3113.0 -515.5Q3175 -480 3210.5 -417.5Q3246 -355 3246 -273Q3246 -192 3211.0 -129.5Q3176 -67 3114.0 -31.5Q3052 4 2971 4ZM2971 -86Q3023 -86 3063.0 -110.0Q3103 -134 3125.5 -176.0Q3148 -218 3148 -273Q3148 -328 3125.5 -370.5Q3103 -413 3063.0 -437.0Q3023 -461 2971 -461Q2919 -461 2879.0 -437.0Q2839 -413 2816.0 -370.5Q2793 -328 2793 -273Q2793 -218 2816.0 -176.0Q2839 -134 2879.0 -110.0Q2919 -86 2971 -86Z" fill="currentColor" stroke="currentColor" stroke-width="20" stroke-linejoin="round"></path>
      </svg>
      @if (view(); as view) {
        <div class="version" aria-live="polite">
          <div class="version__text">
            <div>{{ view.title }}</div>
            <div class="version__detail">{{ view.detail }}</div>
          </div>
          @if (view.button; as button) {
            <button
              type="button"
              class="button"
              [class.waiting]="button.does !== 'check'"
              (click)="run(button.does)"
            >
              {{ button.label }}
            </button>
          }
        </div>
        @if (state()?.phase === "downloading") {
          <app-progress-bar class="progress" [indeterminate]="true"></app-progress-bar>
        }
        @if (state()?.version; as newVersion) {
          <div class="links">
            <button type="button" class="link" (click)="openChanges()">
              What's new in {{ newVersion }}
            </button>
            @if (state()?.phase === "available" || state()?.phase === "ready") {
              <button type="button" class="link" (click)="run('check')">Check for updates</button>
            }
          </div>
        }
      }

      <div class="links more">
        <button type="button" class="link" (click)="openChanges()">Changelog</button>
        <button type="button" class="link" (click)="openDocumentation()">Documentation</button>
        <button type="button" class="link" (click)="openLog()">Open log</button>
        <button type="button" class="link" (click)="openLicenses()">Third-party licenses</button>
      </div>
    </div>
  `,
  styles: `
    :host {
      font-size: var(--panel-font-size);
      display: block;
      height: 100%;
    }

    .about {
      height: 100%;
      overflow-y: auto;
      padding: 0.5rem 0;
    }

    .about__logo {
      color: var(--foreground-color);
      height: 2.1rem;
      width: auto;
    }

    .version {
      align-items: center;
      display: flex;
      gap: 0.75rem;
      margin-top: 1.1rem;
    }

    .version__text {
      flex: 1;
      min-width: 0;
    }

    .version__detail {
      color: color-mix(in srgb, var(--foreground-color) var(--opacity-strong), transparent);
    }

    .version .button {
      flex: none;
    }

    /* The only colour in the panel: a new version waits for the user. */
    .button.waiting {
      background: var(--highlight-color);
      border-color: var(--highlight-color);
      color: var(--background-color);
    }

    .button.waiting:hover {
      background: var(--highlight-color);
      border-color: var(--foreground-color);
    }

    .progress {
      margin-top: 0.5rem;
    }

    .links {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem 1rem;
      justify-content: space-between;
      margin-top: 0.6rem;
    }

    .link {
      background: none;
      border: none;
      color: var(--highlight-color);
      padding: 0;
    }

    .link:hover {
      text-decoration: underline;
    }

    .more {
      border-top: 1px solid var(--frame-border-color);
      justify-content: flex-start;
      margin-top: 1rem;
      padding-top: 0.75rem;
    }
  `,
})
export class UpdaterSideComponent {
  protected readonly state: Signal<UpdaterState | undefined>;
  protected readonly view = computed(() => {
    const state = this.state();
    return state && updateView(state);
  });

  constructor(
    private readonly updaterService: UpdaterService,
    private readonly opener: Opener,
    private readonly paths: Paths,
    private readonly bus: AppBus,
    private readonly dialogs: DialogService,
  ) {
    this.state = this.updaterService.state;
  }

  protected run(does: ButtonAction): void {
    switch (does) {
      case "check":
        void this.updaterService.checkNow();
        return;
      case "install":
        void this.updaterService.install();
        return;
      case "download":
        void this.updaterService.openDownloadPage();
    }
  }

  protected openChanges(): void {
    void this.opener.openUrl(CHANGES_URL);
  }

  protected openDocumentation(): void {
    this.bus.publish(ActionFired.create("open_documentation"));
  }

  protected openLicenses(): void {
    this.dialogs.open(ThirdPartyLicensesDialogComponent, {
      title: "Third-party licenses",
      showCloseButton: true,
    });
  }

  protected async openLog(): Promise<void> {
    await this.opener.openPath(await this.paths.cognoLogFilePath());
  }
}

type ButtonAction = "check" | "install" | "download";

interface UpdateButton {
  readonly label: string;
  readonly does: ButtonAction;
}

interface UpdateView {
  readonly title: string;
  readonly detail: string;
  readonly button?: UpdateButton;
}

const CHECK_BUTTON: UpdateButton = { label: "Check for updates", does: "check" };
const INSTALL_BUTTON: UpdateButton = { label: "Update now", does: "install" };
const DOWNLOAD_BUTTON: UpdateButton = { label: "Download", does: "download" };

/** What the panel says about an update, and the one button that goes with it. */
export function updateView(state: UpdaterState): UpdateView {
  const running = `Cogno ${state.currentVersion}`;
  const offered = `Cogno ${state.version}`;
  const youHave = `You have ${state.currentVersion}.`;
  const installing = `${youHave} Running processes will end.`;

  switch (state.phase) {
    case "idle":
      return { title: running, detail: "Not checked for updates yet", button: CHECK_BUTTON };
    case "checking":
      return { title: running, detail: "Checking for updates..." };
    case "upToDate":
      return { title: running, detail: "Up to date", button: CHECK_BUTTON };
    case "available":
      return {
        title: `${offered} is available`,
        ...{
          cogno: { detail: installing, button: INSTALL_BUTTON },
          packageManager: { detail: `${youHave} Update it with your package manager.` },
          user: { detail: youHave, button: DOWNLOAD_BUTTON },
        }[state.installer],
      };
    case "downloading":
      return { title: `Downloading ${offered}...`, detail: youHave };
    case "ready":
      return {
        title: `${offered} is ready`,
        detail: installing,
        button: { label: "Restart to update", does: "install" },
      };
    case "failed":
      return {
        title: state.version
          ? `The update to ${state.version} failed`
          : "Could not check for updates",
        detail: `You still have ${state.currentVersion}.`,
        button: { label: "Try again", does: "check" },
      };
  }
}
