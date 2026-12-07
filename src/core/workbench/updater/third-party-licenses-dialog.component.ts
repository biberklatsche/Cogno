import { ChangeDetectionStrategy, Component, OnInit, signal } from "@angular/core";

/** Written before every build by `scripts/generate-third-party-licenses.ts`. */
const LICENSES_URL = "assets/third-party-licenses.txt";

/** The packages Cogno is built from, with their licenses and license texts. */
@Component({
  selector: "app-third-party-licenses-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<pre class="licenses" tabindex="0">{{ text() }}</pre>`,
  styles: `
    .licenses {
      font-family: monospace;
      font-size: 0.8rem;
      height: min(70vh, 48rem);
      line-height: 1.4;
      margin: 0;
      overflow: auto;
      user-select: text;
      white-space: pre-wrap;
      width: min(48rem, calc(100vw - 6rem));
      word-break: break-word;
    }
  `,
})
export class ThirdPartyLicensesDialogComponent implements OnInit {
  readonly text = signal("Loading...");

  async ngOnInit(): Promise<void> {
    this.text.set(await this.read());
  }

  /** The file as it was built into the app. */
  protected async read(): Promise<string> {
    try {
      const response = await fetch(LICENSES_URL);
      if (response.ok) return await response.text();
    } catch {
      // Said below.
    }
    return "The licenses could not be read.";
  }
}
