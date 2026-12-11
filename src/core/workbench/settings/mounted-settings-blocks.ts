import {
  ApplicationRef,
  ComponentRef,
  createComponent,
  DestroyRef,
  Directive,
  ElementRef,
  EnvironmentInjector,
  effect,
  Injector,
  input,
  Type,
} from "@angular/core";

/**
 * The features' settings blocks of one opening of the settings. Each is
 * created once, when it first becomes active, and ends with the panel or
 * when its feature stops; in between the panel only moves its element to
 * where its settings stand, or takes it out while they are not in view
 * (another section, a search). So a block's life is one opening of the
 * settings: what it asks once per opening, it asks once; what it started
 * there, it backs out of when the settings close.
 */
export class MountedSettingsBlocks {
  private readonly blocks = new Map<Type<unknown>, ComponentRef<unknown>>();

  constructor(
    private readonly applicationRef: ApplicationRef,
    private readonly environmentInjector: EnvironmentInjector,
    private readonly elementInjector: Injector,
  ) {}

  /** Creates the blocks that became active and ends those that are no more. */
  sync(active: ReadonlyArray<Type<unknown>>): void {
    for (const [component, block] of this.blocks) {
      if (active.includes(component)) continue;
      block.destroy();
      this.blocks.delete(component);
    }
    for (const component of active) {
      if (this.blocks.has(component)) continue;
      const block = createComponent(component, {
        environmentInjector: this.environmentInjector,
        elementInjector: this.elementInjector,
      });
      // Checked with the app, wherever its element stands or does not.
      this.applicationRef.attachView(block.hostView);
      this.blocks.set(component, block);
    }
  }

  element(component: Type<unknown>): HTMLElement | undefined {
    return this.blocks.get(component)?.location.nativeElement;
  }

  destroy(): void {
    for (const block of this.blocks.values()) block.destroy();
    this.blocks.clear();
  }
}

/** Holds a block's element at this place while the place is there. */
@Directive({ selector: "[appSettingsBlockAt]", standalone: true })
export class SettingsBlockAtDirective {
  readonly appSettingsBlockAt = input<HTMLElement | undefined>();

  constructor(host: ElementRef<HTMLElement>, destroyRef: DestroyRef) {
    let held: HTMLElement | undefined;
    effect(() => {
      held = this.appSettingsBlockAt();
      host.nativeElement.replaceChildren(...(held ? [held] : []));
    });
    // Taken out, not ended: it stays alive until the settings close.
    destroyRef.onDestroy(() => held?.remove());
  }
}
