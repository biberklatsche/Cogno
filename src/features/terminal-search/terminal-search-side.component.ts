import { ChangeDetectionStrategy, Component, ElementRef, effect, viewChild } from "@angular/core";
import {
  TerminalSearchLineMatchContract,
  TerminalSearchLineResultContract,
} from "@cogno/shared/domain";
import { SideMenuSearchInputComponent, TooltipDirective } from "@cogno/shared/ui";
import { scrollSelectedListItemIntoView } from "@cogno/shared/ui/common/navigation/scroll-selected-list-item";
import { TerminalSearchService } from "./terminal-search.service";
import { createSearchResultId } from "./terminal-search-state";

type SearchTextSegment = {
  text: string;
  /** The match this text is, if it is one. */
  match?: TerminalSearchLineMatchContract;
};

@Component({
  selector: "app-terminal-search-side",
  standalone: true,
  imports: [SideMenuSearchInputComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
        <div class="search-controls">
            <app-side-menu-search-input
                class="search-input"
                placeholder="Search active terminal..."
                [value]="state().query"
                (query)="terminalSearchService.submitSearchQuery($event)"
            ></app-side-menu-search-input>
            <button
                type="button"
                class="button"
                [class.active]="state().caseSensitive"
                [style.background-color]="state().caseSensitive ? colors().match.background : null"
                [style.border-color]="state().caseSensitive ? colors().match.border : null"
                [appTooltip]="'Case sensitive'"
                (click)="$event.stopPropagation(); terminalSearchService.toggleCaseSensitive()"
            >
                Aa
            </button>
            <button
                type="button"
                class="button"
                [class.active]="state().regularExpression"
                [style.background-color]="state().regularExpression ? colors().match.background : null"
                [style.border-color]="state().regularExpression ? colors().match.border : null"
                [appTooltip]="'Regular expression'"
                (click)="$event.stopPropagation(); terminalSearchService.toggleRegularExpression()"
            >
                .*
            </button>
        </div>
        @if (isBlockSearchActive()) {
            <div class="block-search-banner">
                <span>Block search active</span>
                <button type="button" class="button small" (click)="$event.stopPropagation(); terminalSearchService.clearBlockSearch()">
                    Clear
                </button>
            </div>
        }

        @if (state().query.trim().length === 0) {
            <div class="helper-text">Type to search in the active terminal pane.</div>
        } @else {
            @if (state().results.length > 0) {
                <div class="result-header">{{ selectedMatchNumber() }} of {{ state().matchCount }}</div>
                <ul #resultListElement class="result-list">
                    @for (searchLine of state().results; track trackSearchLine(searchLine)) {
                        <li
                            class="result-line"
                            [class.selected]="selectedMatch()?.line === searchLine"
                            (click)="terminalSearchService.selectMatch(searchLine)"
                        >
                            <span class="line-content">
                                @for (segment of buildSegments(searchLine); track trackSegment(segment, $index)) {
                                    @if (segment.match; as match) {
                                        <span
                                            class="match"
                                            [style.background-color]="colorsOf(match).background"
                                            [style.border]="'1px solid ' + colorsOf(match).border"
                                            (click)="$event.stopPropagation(); terminalSearchService.selectMatch(searchLine, match)"
                                        >{{ segment.text }}</span>
                                    } @else {
                                        <span>{{ segment.text }}</span>
                                    }
                                }
                            </span>
                        </li>
                    }
                </ul>
                @if (state().hasMoreResults) {
                    <button type="button" class="button" (click)="terminalSearchService.loadMoreSearchResults()">Load more</button>
                }
            } @else {
                <div class="helper-text">No matches</div>
            }
        }
    `,
  styles: [
    `
            :host {
              font-size: var(--panel-font-size);
                display: flex;
                flex-direction: column;
                height: 100%;
                overflow: hidden;
                gap: 0.5rem;
            }

            .search-controls {
                display: flex;
                align-items: center;
                gap: 0.35rem;
            }

            .search-input {
                flex: 1;
                min-width: 0;
            }

            .result-header,
            .helper-text {
                font-size: 0.85rem;
                opacity: 0.7;
            }

            .block-search-banner {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 0.75rem;
                color: var(--highlight-color);
                font-size: 0.85rem;
                font-weight: 600;
            }

            .result-list {
                list-style: none;
                margin: 0;
                padding: 0;
                overflow: auto;
                display: flex;
                flex-direction: column;
                gap: 2px;
            }

            .result-line {
                display: block;
                padding: 0.35rem 0.25rem;
                border-radius: 4px;

                &:hover,
                &.selected {
                    background: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color));
                }
            }

            .line-content {
                display: block;
                white-space: pre-wrap;
                word-break: break-word;
                line-height: 1.3;
                font-family: monospace;
            }

            .match {
                border-radius: 2px;
            }
        `,
  ],
})
export class TerminalSearchSideComponent {
  readonly state = this.terminalSearchService.state;
  readonly isBlockSearchActive = this.terminalSearchService.isBlockSearchActive;
  readonly selectedMatchNumber = this.terminalSearchService.selectedMatchNumber;
  readonly selectedMatch = this.terminalSearchService.selectedMatch;
  readonly colors = this.terminalSearchService.colors;
  private readonly resultListElement = viewChild<ElementRef<HTMLUListElement>>("resultListElement");

  constructor(readonly terminalSearchService: TerminalSearchService) {
    effect(() => {
      const selectedSearchLine = this.selectedMatch()?.line;
      const resultListElement = this.resultListElement()?.nativeElement;
      if (!selectedSearchLine || !resultListElement) {
        return;
      }

      scrollSelectedListItemIntoView(
        resultListElement,
        this.state().results.indexOf(selectedSearchLine),
      );
    });
  }

  /** The colours of a match in the list: its own for the selected one. */
  colorsOf(match: TerminalSearchLineMatchContract): { background: string; border: string } {
    return this.selectedMatch()?.match === match ? this.colors().activeMatch : this.colors().match;
  }

  trackSearchLine(searchLine: TerminalSearchLineResultContract): string {
    return createSearchResultId(searchLine);
  }

  trackSegment(segment: SearchTextSegment, index: number): string {
    return `${index}:${segment.text}:${segment.match !== undefined}`;
  }

  /** The line text cut at its matches, so each match is its own highlighted span. */
  buildSegments(searchLine: TerminalSearchLineResultContract): SearchTextSegment[] {
    const text = searchLine.lineText;
    const segments: SearchTextSegment[] = [];
    let index = 0;
    for (const match of searchLine.matches) {
      if (match.startIndex > index) {
        segments.push({ text: text.slice(index, match.startIndex) });
      }
      segments.push({ text: text.slice(match.startIndex, match.endIndex), match });
      index = match.endIndex;
    }
    if (index < text.length || segments.length === 0) {
      segments.push({ text: text.slice(index) });
    }
    return segments;
  }
}
