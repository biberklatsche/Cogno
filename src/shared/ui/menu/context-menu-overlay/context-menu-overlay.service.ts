import {
  ApplicationRef,
  ComponentRef,
  createComponent,
  EnvironmentInjector,
  Injectable,
} from "@angular/core";
import { ContextMenuComponent } from "./context-menu.component";

export type Point = { x: number; y: number };
type ContextMenuHorizontalAlign = "left" | "right";
export type ContextMenuOpenOptions = {
  horizontalAlign?: ContextMenuHorizontalAlign;
  /**
   * For a menu a click on its element opens (`openAtElement`): the next click
   * there closes it again, instead of opening it anew.
   */
  toggle?: boolean;
};

export interface ContextMenuOverlayRef {
  close: () => void;
  isOpen: () => boolean;
}

@Injectable({ providedIn: "root" })
export class ContextMenuOverlayService {
  private current?: {
    host: HTMLDivElement;
    compRef: ComponentRef<ContextMenuComponent>;
    removeOutsideListener: () => void;
    removeKeyListener: () => void;
    removeScrollResizeListener: () => void;
    /** The element whose click closes this menu again (`toggle`). */
    toggleAnchor?: HTMLElement;
  };

  private lastOpenEventTs = 0;

  constructor(
    private appRef: ApplicationRef,
    private env: EnvironmentInjector,
  ) {}

  openAtPoint(
    pointOrEvent: Point | MouseEvent,
    inputs?: Partial<ContextMenuComponent>,
    options?: ContextMenuOpenOptions,
  ): ContextMenuOverlayRef {
    return this.open(pointOrEvent, inputs, options);
  }

  private open(
    pointOrEvent: Point | MouseEvent,
    inputs?: Partial<ContextMenuComponent>,
    options?: ContextMenuOpenOptions,
    toggleAnchor?: HTMLElement,
  ): ContextMenuOverlayRef {
    const point: Point = this.toPoint(pointOrEvent);
    this.lastOpenEventTs = this.isMouseEvent(pointOrEvent)
      ? pointOrEvent.timeStamp
      : performance.now();
    const horizontalAlign: ContextMenuHorizontalAlign = options?.horizontalAlign ?? "left";

    this.close();

    const host = document.createElement("div");
    host.classList.add("menu-overlay-host");
    Object.assign(host.style, {
      position: "fixed",
      left: `${point.x}px`,
      top: `${point.y + 2}px`,
      zIndex: "100000",
      visibility: "hidden",
    } as CSSStyleDeclaration);

    document.body.appendChild(host);

    const compRef = createComponent(ContextMenuComponent, {
      environmentInjector: this.env,
      hostElement: host,
    });

    const instance = compRef.instance;
    instance.close = () => this.close();

    if (inputs) {
      Object.assign(instance, inputs);
    }

    this.appRef.attachView(compRef.hostView);

    requestAnimationFrame(() => {
      if (horizontalAlign === "right") {
        const rect = host.getBoundingClientRect();
        host.style.left = `${point.x - rect.width}px`;
      }
      this.repositionWithinViewport(host);
      host.style.visibility = "visible";
    });

    const pointerListener = (ev: PointerEvent) => {
      if (Math.abs(ev.timeStamp - this.lastOpenEventTs) < 2) return;
      // A press on the element that toggles this menu is its click's to answer.
      if (toggleAnchor?.contains(ev.target as Node)) return;
      if (!host.contains(ev.target as Node)) {
        this.close();
      }
    };
    document.addEventListener("pointerdown", pointerListener, true);

    const keyListener = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") this.close();
    };
    document.addEventListener("keydown", keyListener, true);

    const sr = () => this.close();
    window.addEventListener("resize", sr, true);

    this.current = {
      host,
      compRef,
      toggleAnchor,
      removeOutsideListener: () =>
        document.removeEventListener("pointerdown", pointerListener, true),
      removeKeyListener: () => document.removeEventListener("keydown", keyListener, true),
      removeScrollResizeListener: () => {
        window.removeEventListener("resize", sr, true);
      },
    };

    // The handle is this menu's own: it neither closes nor reports a later one.
    const ref: ContextMenuOverlayRef = {
      close: () => {
        if (this.current?.host === host) this.close();
      },
      isOpen: () => this.current?.host === host,
    };

    return ref;
  }

  openAtElement(
    el: HTMLElement,
    inputs?: Partial<ContextMenuComponent>,
    options?: ContextMenuOpenOptions,
  ): ContextMenuOverlayRef {
    const toggleAnchor = options?.toggle ? el : undefined;
    if (toggleAnchor && this.current?.toggleAnchor === toggleAnchor) {
      this.close();
      return { close: () => {}, isOpen: () => false };
    }
    const rect = el.getBoundingClientRect();
    const point: Point = { x: rect.left, y: rect.bottom };
    if (options?.horizontalAlign === "right") {
      point.x = rect.right;
    }
    return this.open(point, inputs, options, toggleAnchor);
  }

  /**
   * Whether a menu is open. It acts on what it was opened for: while it is
   * open, whoever handles keys for what is behind it asks here and leaves
   * them alone.
   */
  isOpen(): boolean {
    return this.current !== undefined;
  }

  close() {
    if (!this.current) return;
    const { host, compRef, removeKeyListener, removeOutsideListener, removeScrollResizeListener } =
      this.current;
    removeOutsideListener();
    removeKeyListener();
    removeScrollResizeListener();
    this.appRef.detachView(compRef.hostView);
    compRef.destroy();
    host.remove();
    this.current = undefined;
  }

  private repositionWithinViewport(host: HTMLDivElement) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const padding = 8;

    let rect = host.getBoundingClientRect();
    let left = rect.left;
    let top = rect.top;
    let w = rect.width;
    let h = rect.height;

    const maxW = Math.max(0, vw - padding * 2);
    const maxH = Math.max(0, vh - padding * 2);

    if (w > maxW) {
      host.style.maxWidth = `${maxW}px`;
      host.style.overflowX = "auto";
    }
    if (h > maxH) {
      host.style.maxHeight = `${maxH}px`;
      host.style.overflowY = "auto";
    }

    rect = host.getBoundingClientRect();
    w = rect.width;
    h = rect.height;

    if (left + w > vw - padding) left = Math.max(padding, vw - padding - w);
    if (top + h > vh - padding) top = Math.max(padding, vh - padding - h);
    if (left < padding) left = padding;
    if (top < padding) top = padding;

    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
  }

  private isMouseEvent(p: Point | MouseEvent): p is MouseEvent {
    return (
      typeof (p as MouseEvent).clientX === "number" && typeof (p as MouseEvent).clientY === "number"
    );
  }

  private toPoint(p: Point | MouseEvent): Point {
    if (this.isMouseEvent(p)) {
      return { x: p.clientX, y: p.clientY };
    }
    return p;
  }
}
