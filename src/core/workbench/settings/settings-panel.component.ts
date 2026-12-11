import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  EnvironmentInjector,
  effect,
  Injector,
  Signal,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { SettingDescriptor, valueAt } from "@cogno/core/infrastructure/config/config-schema-walker";
import { Theme, themeById, themeSettings } from "@cogno/core/infrastructure/config/themes";
import { ActionFired } from "@cogno/core/workbench/bus/action.models";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { FeatureHost, PlacedSettingsBlock } from "@cogno/core/workbench/feature-host/feature-host";
import { ThemePickerComponent } from "@cogno/core/workbench/theme/theme-picker.component";
import { OsPlatform } from "@cogno/platform/os";
import {
  ColorFieldComponent,
  IconComponent,
  SideMenuSearchInputComponent,
  ToggleSwitchComponent,
  TooltipDirective,
} from "@cogno/shared/ui";
import { MarkedTextComponent } from "./marked-text.component";
import { MountedSettingsBlocks, SettingsBlockAtDirective } from "./mounted-settings-blocks";
import { settingDescriptors, THEME_KEY } from "./setting-descriptors";
import { SettingsNavigation } from "./settings-navigation";
import {
  buildSettingRows,
  buildSettingsView,
  parseInput,
  placeSettingsBlocks,
  SettingRow,
  SettingsView,
  sectionOfKey,
} from "./settings-view";

/**
 * Every setting, from the schema: searchable, grouped by section, each with
 * its description, default and a control for its type. A change is written
 * to the settings file at once and read back from it, so what the panel shows
 * is what the file says. Maps of user-named entries and keybinds are edited
 * in the file; the panel says so and opens it.
 */
@Component({
  selector: "app-settings-panel",
  standalone: true,
  imports: [
    SettingsBlockAtDirective,
    ColorFieldComponent,
    IconComponent,
    MarkedTextComponent,
    SideMenuSearchInputComponent,
    ThemePickerComponent,
    ToggleSwitchComponent,
    TooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="top">
      <app-side-menu-search-input
        class="search"
        placeholder="Search settings"
        [value]="query()"
        (query)="query.set($event)"
      ></app-side-menu-search-input>
      <button type="button" class="file-link" (click)="openConfigFile()">
        <app-icon name="mdiOpenInNew"></app-icon>
        Edit in settings file
      </button>
    </div>

    <div class="body">
      <nav class="sections">
        @for (section of view().sections; track section.title) {
          <button
            type="button"
            class="section"
            [class.active]="!view().searching && section.title === activeSection()"
            (click)="showSection(section.title, rowsElement)"
          >
            <span>{{ section.title }}</span>
            @if (view().searching) {
              <span class="count">{{ section.count }}</span>
            }
          </button>
        }
      </nav>
      <select class="sections-select" (change)="showSection(select.value, rowsElement)" #select>
        @for (section of view().sections; track section.title) {
          <option [value]="section.title" [selected]="section.title === activeSection()">{{ section.title }}</option>
        }
      </select>

      <div class="rows" #rowsElement>
        @if (!view().searching) {
          <h2 class="title">{{ activeSection() }}</h2>
          @if (activeSection() === colorSection) {
            <app-theme-picker class="themes" [selected]="theme()" (picked)="pickTheme($event)" />
          }
        }
        @if (view().blocks.length === 0) {
          <p class="empty">No setting matches.</p>
        }
        @for (block of view().blocks; track block.key) {
          @for (heading of block.headings; track heading.key) {
            <h3 [class]="'group level-' + heading.level" [attr.data-section]="heading.level === 0 ? heading.title : null">
              <!-- A section's name is searched, a group's is not. -->
              @if (heading.level === 0) {
                <app-marked-text [text]="heading.title" [terms]="view().terms" />
              } @else {
                {{ heading.title }}
              }
            </h3>
            @if (heading.description) {
              <p class="group-description"><app-marked-text [text]="heading.description" [terms]="view().terms" /></p>
            }
          }
          <div class="block" [class.grouped]="block.grouped">
          @if (block.title) {
            <header class="block-head">
              <h4>{{ block.title }}</h4>
              @if (block.description) {
                <p><app-marked-text [text]="block.description" [terms]="view().terms" /></p>
              }
            </header>
          }
          @for (row of block.rows; track row.key) {
          <!-- A short control stands beside the text; one that takes text gets the line below it. -->
          <section class="row" [class.wide]="isWide(row)">
            <div class="text">
              <header class="row-head">
                <code class="key"><app-marked-text [text]="row.key" [terms]="view().terms" /></code>
                <!-- Always in the layout, so a row never changes height when it becomes modified. -->
                <button
                  type="button"
                  class="button icon-button reset"
                  [class.hidden]="!row.modified"
                  [attr.aria-hidden]="!row.modified"
                  [tabindex]="row.modified ? 0 : -1"
                  appTooltip="Reset to default"
                  (click)="reset(row)"
                >
                  <app-icon name="mdiUndoVariant"></app-icon>
                </button>
              </header>
              <!-- On one line: a line break between the parts would show as a space around every code span. -->
              <p class="description">@for (part of row.descriptionParts; track $index) {@if (part.code) {<code><app-marked-text [text]="part.text" [terms]="view().terms" /></code>} @else {<app-marked-text [text]="part.text" [terms]="view().terms" />}}</p>
              @if (errors()[row.key]; as error) {
                <p class="error">{{ error }}</p>
              } @else if (row.default !== undefined) {
                <!-- Always there, so a row keeps its height when its value changes. -->
                <p class="default">Default: <code>{{ row.default === "" ? "(empty)" : row.default }}</code></p>
              }
            </div>
            <div class="control">
              @switch (row.control.kind) {
                @case ("boolean") {
                  <button
                    type="button"
                    class="toggle"
                    role="switch"
                    [attr.aria-checked]="row.value === 'true'"
                    [attr.aria-label]="row.key"
                    (click)="write(row, row.value === 'true' ? 'false' : 'true')"
                  >
                    <app-toggle-switch [checked]="row.value === 'true'"></app-toggle-switch>
                  </button>
                }
                @case ("enum") {
                  <select (change)="write(row, enumSelect.value)" #enumSelect>
                    @for (option of row.control.values; track option) {
                      <option [value]="option" [selected]="option === row.value">{{ option }}</option>
                    }
                  </select>
                }
                @case ("number") {
                  <input
                    type="number"
                    [value]="row.value"
                    [min]="row.control.min ?? null"
                    [max]="row.control.max ?? null"
                    [step]="row.control.integer ? 1 : 'any'"
                    (change)="write(row, numberInput.value)"
                    #numberInput
                  />
                }
                @case ("string") {
                  @if (row.control.hexColor) {
                    <app-color-field
                      [value]="row.value"
                      [placeholder]="row.default ?? ''"
                      (valueChange)="write(row, $event)"
                    ></app-color-field>
                  } @else {
                    <input
                      type="text"
                      spellcheck="false"
                      autocomplete="off"
                      [value]="row.value"
                      [placeholder]="row.default ?? ''"
                      (change)="write(row, stringInput.value)"
                      #stringInput
                    />
                  }
                }
                @case ("file-only") {
                  <button type="button" class="file-link" (click)="openConfigFile()">
                    <app-icon name="mdiOpenInNew"></app-icon>
                    Edit in settings file
                  </button>
                }
                @default {
                  <input
                    type="text"
                    spellcheck="false"
                    autocomplete="off"
                    [value]="row.value"
                    [placeholder]="row.default ?? ''"
                    (change)="write(row, textInput.value)"
                    #textInput
                  />
                }
              }
            </div>
          </section>
          }
          <!-- What a feature adds below its settings: no config key, so not rendered from the schema. -->
          @for (extra of extrasAfter().get(block.key) ?? []; track extra.component) {
            <section class="row extra" [appSettingsBlockAt]="mounted.element(extra.component)"></section>
          }
          </div>
        }
      </div>
    </div>
  `,
  styles: [
    `
      :host {
        --settings-rule: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-3)), var(--background-color));
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        gap: 0.75rem;
        font-size: var(--panel-font-size);
        container-type: inline-size;
      }
      .top {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }
      .search {
        flex: 1 1 auto;
        min-width: 0;
      }
      /* Opens the settings file, outside the panel: a link, in the colour that marks one. */
      .file-link {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        padding: 0;
        border: none;
        background: none;
        color: var(--highlight-color);
        font: inherit;
        font-size: 0.9rem;
        white-space: nowrap;
        text-underline-offset: 2px;
      }
      .file-link:hover {
        text-decoration: underline;
      }
      .body {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      .sections {
        display: none;
        flex: 0 0 10rem;
        flex-direction: column;
        gap: 2px;
        overflow: auto;
      }
      .sections-select {
        display: block;
        width: 100%;
      }
      /* Wide enough for two columns: the sections stand on the left, as in a settings app. */
      @container (min-width: 520px) {
        .body {
          flex-direction: row;
          gap: 1.5rem;
        }
        .sections {
          display: flex;
        }
        .sections-select {
          display: none;
        }
      }
      .section {
        display: flex;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.45rem 0.6rem;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
        opacity: 0.75;
      }
      .section:hover,
      .section.active {
        opacity: 1;
        background: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color));
      }
      .count {
        opacity: 0.6;
      }
      .rows {
        flex: 1 1 auto;
        min-width: 0;
        min-height: 0;
        overflow: auto;
        display: flex;
        flex-direction: column;
        padding-right: 0.5rem;
      }
      /* The section's name heads the page; while searching each section heads its own rows. */
      .title,
      .group.level-0 {
        margin: 0 0 0.25rem;
        font-size: 1.3em;
        font-weight: 500;
        line-height: 1.3;
      }
      .group.level-0 {
        margin-top: 2rem;
      }
      /* A group that holds groups heads them: its name, then what it is about. */
      .group {
        margin: 2rem 0 0;
        font-size: 1.05em;
        font-weight: 600;
        line-height: 1.3;
      }
      .rows > .group:first-child {
        margin-top: 0;
      }
      .group-description {
        margin: 0.2rem 0 0;
        font-size: 0.9em;
        line-height: 1.45;
        opacity: 0.65;
      }
      /* The rows of one group stand on one surface, mixed from the theme like every other. */
      .block.grouped {
        margin-top: 0.75rem;
        padding: 0 1rem;
        border: 1px solid var(--settings-rule);
        border-radius: var(--button-border-radius);
        background: color-mix(in srgb, color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-1)), var(--background-color)) var(--menu-opacity-ct2), transparent);
      }
      .block-head {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 0.1rem 0.75rem;
        padding: 0.7rem 0 0.6rem;
        border-bottom: 1px solid var(--settings-rule);
      }
      .block-head h4 {
        margin: 0;
        font-size: 0.95em;
        font-weight: 600;
      }
      .block-head p {
        margin: 0;
        font-size: 0.88em;
        opacity: 0.6;
      }
      .row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: 0.5rem 1.5rem;
        padding: 1rem 0;
      }
      /* A rule between two rows of a block. */
      .row + .row {
        border-top: 1px solid var(--settings-rule);
      }
      .row.extra {
        display: block;
      }
      .text {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
      }
      .control {
        display: flex;
        justify-content: flex-end;
        min-width: 0;
      }
      .row.wide {
        grid-template-columns: minmax(0, 1fr);
      }
      .row.wide .control {
        justify-content: flex-start;
      }
      /* With room to spare, a text field stands beside its description like every other control. */
      @container (min-width: 820px) {
        .row.wide {
          grid-template-columns: minmax(0, 1fr) minmax(0, 18rem);
        }
        .row.wide .control {
          justify-content: flex-end;
        }
      }
      .row-head {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        /* The reset button's height, whether it is shown or not. */
        min-height: 26px;
      }
      .reset.hidden {
        visibility: hidden;
        pointer-events: none;
      }
      /* The key is what the file says, so it names the row. */
      .key {
        font-family: var(--terminal-font-family, monospace);
        font-size: 1.05em;
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      .themes {
        margin-bottom: 1rem;
      }
      .description code {
        font-family: var(--terminal-font-family, monospace);
        font-size: 0.95em;
      }
      .description {
        margin: 0;
        font-size: 0.92em;
        line-height: 1.45;
        opacity: 0.7;
      }
      .toggle {
        display: inline-flex;
        align-items: center;
        padding: 0.2rem 0;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
      }
      .control input,
      .control select,
      .control app-color-field {
        width: 100%;
        max-width: 24rem;
        font-size: inherit;
      }
      .control select {
        width: auto;
      }
      .control input[type="number"] {
        width: 7rem;
      }
      .default,
      .error,
      .empty {
        margin: 0;
        font-size: 0.85em;
        opacity: 0.55;
      }
      .empty {
        padding: 1rem 0;
      }
      .error {
        opacity: 1;
        color: var(--color-error, inherit);
      }
    `,
  ],
})
export class SettingsPanelComponent {
  readonly query = signal("");
  readonly activeSection = signal("");
  /** Why the last write of a key was refused; cleared by the next successful one. */
  readonly errors = signal<Readonly<Record<string, string>>>({});
  readonly view: Signal<SettingsView>;
  /** The section the themes head: the one of the colours they set. */
  readonly colorSection: string | undefined;
  /** The theme chosen with `color.theme`. */
  readonly theme: Signal<Theme>;

  private readonly configuration = signal<Readonly<Record<string, unknown>> | undefined>(undefined);
  private readonly userKeys = signal<ReadonlySet<string>>(new Set());
  private readonly descriptors: ReadonlyArray<SettingDescriptor>;
  private readonly settingsBlocks = signal<ReadonlyArray<PlacedSettingsBlock>>([]);
  /** Each active feature's settings block, by the key of the last block that shows its settings. */
  readonly extrasAfter: Signal<ReadonlyMap<string, ReadonlyArray<PlacedSettingsBlock>>>;
  /** The features' blocks of this opening of the settings. */
  readonly mounted: MountedSettingsBlocks;

  constructor(
    private readonly config: ConfigService,
    private readonly bus: AppBus,
    os: OsPlatform,
    destroyRef: DestroyRef,
    navigation: SettingsNavigation,
    featureHost: FeatureHost,
    applicationRef: ApplicationRef,
    environmentInjector: EnvironmentInjector,
    injector: Injector,
  ) {
    this.mounted = new MountedSettingsBlocks(applicationRef, environmentInjector, injector);
    destroyRef.onDestroy(() => this.mounted.destroy());
    featureHost.reconciled$.pipe(takeUntilDestroyed(destroyRef)).subscribe(() => {
      const active = featureHost.getActiveSettingsBlocks();
      this.mounted.sync(active.map((block) => block.component));
      this.settingsBlocks.set(active);
    });
    const platform = os.platform();
    // The theme is chosen with the tiles that head its section, not in a row of its own.
    this.descriptors = settingDescriptors(config).filter(
      (descriptor) => descriptor.key !== THEME_KEY,
    );
    this.activeSection.set(this.descriptors[0]?.section ?? "");
    this.colorSection = sectionOfKey(this.descriptors, "color");
    this.theme = computed(() => themeById(valueAt(this.configuration(), THEME_KEY)));
    // Asked for by key, on open or while already open: show that section.
    effect(() => {
      const key = navigation.requestedKey();
      if (key === undefined) return;
      navigation.taken();
      const section = sectionOfKey(this.descriptors, key);
      if (!section) return;
      this.activeSection.set(section);
      this.query.set("");
    });
    config.config$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((configuration) => this.configuration.set(configuration));
    config.userKeys$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((keys) => this.userKeys.set(keys));
    // Two steps, so a keystroke in the search filters rows instead of rebuilding them.
    const rows = computed(() =>
      buildSettingRows({
        descriptors: this.descriptors,
        configuration: this.configuration(),
        userKeys: this.userKeys(),
        platform,
        themeDefaults: themeSettings(this.theme()),
      }),
    );
    this.view = computed(() =>
      buildSettingsView(rows(), { section: this.activeSection(), query: this.query() }),
    );
    this.extrasAfter = computed(() =>
      placeSettingsBlocks(this.view().blocks, this.settingsBlocks()),
    );
  }

  /**
   * Shows a section. While searching the hits of every section are already
   * there, so the search stays and the list moves to this section's hits.
   */
  showSection(title: string, rows: HTMLElement): void {
    this.activeSection.set(title);
    if (!this.view().searching) return;
    Array.from(rows.querySelectorAll<HTMLElement>("[data-section]"))
      .find((heading) => heading.dataset["section"] === title)
      ?.scrollIntoView({ block: "start" });
  }

  write(row: SettingRow, text: string): void {
    const parsed = parseInput(row.control, text);
    if ("error" in parsed) {
      this.errors.update((errors) => ({ ...errors, [row.key]: parsed.error }));
      return;
    }
    void this.config
      .update({ [row.key]: parsed.value })
      .then(() => this.errors.update(({ [row.key]: _, ...rest }) => rest))
      .catch((error: unknown) =>
        this.errors.update((errors) => ({
          ...errors,
          [row.key]: error instanceof Error ? error.message : String(error),
        })),
      );
  }

  /** A control that takes text needs the row's width; a switch, a choice, a number or a link to the file does not. */
  isWide(row: SettingRow): boolean {
    const kind = row.control.kind;
    return kind !== "boolean" && kind !== "enum" && kind !== "number" && kind !== "file-only";
  }

  /** The theme's colours become the defaults; a colour the user set himself stays. */
  pickTheme(theme: Theme): void {
    void this.config.update({ [THEME_KEY]: theme.id });
  }

  /** Takes the key out of the file; the default applies again. */
  reset(row: SettingRow): void {
    void this.config.update({ [row.key]: undefined });
  }

  openConfigFile(): void {
    this.bus.publish(ActionFired.create("open_config"));
  }
}
