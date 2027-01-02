import { computed, DestroyRef, Injectable, Signal, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { TerminalSearchApi } from "@cogno/core/api/terminal-search-api";
import {
  TerminalSearchLineMatchContract,
  TerminalSearchLineResultContract,
  TerminalSearchMatchColorsContract,
  TerminalSearchResultContract,
} from "@cogno/shared/domain";
import {
  createSearchMatchId,
  initialTerminalSearchState,
  isAnswerToCurrentSearch,
  matchesOf,
  RESULT_PAGE_LINE_LIMIT,
  SearchMatch,
  TerminalSearchState,
} from "./terminal-search-state";

@Injectable({ providedIn: "root" })
export class TerminalSearchService {
  private readonly searchInputDebounceMilliseconds = 120;
  private readonly searchStateSignal = signal<TerminalSearchState>(initialTerminalSearchState);
  private readonly explicitlySelectedMatchIdSignal = signal<string | undefined>(undefined);
  private readonly colorsSignal = signal<SearchColors>(DEFAULT_COLORS);
  private readonly matches: Signal<SearchMatch[]> = computed(() => matchesOf(this.state().results));
  private pendingSearchTimeoutHandle?: ReturnType<typeof setTimeout>;
  /**
   * Whether the terminal scrolls to the selected match with the next answer.
   * It does for a search the user asked for, and not when the terminal
   * answers again because it got new output.
   */
  private scrollsWithNextAnswer = false;

  readonly state: Signal<TerminalSearchState> = this.searchStateSignal.asReadonly();
  /** The explicitly selected match while the list still has it, else the newest one. */
  readonly selectedMatch: Signal<SearchMatch | undefined> = computed(() => {
    const matches = this.matches();
    const explicitlySelectedMatchId = this.explicitlySelectedMatchIdSignal();
    return matches.find((match) => match.id === explicitlySelectedMatchId) ?? matches.at(0);
  });
  /** Which match is selected, counted from the oldest: the 3 in "3 of 17". */
  readonly selectedMatchNumber: Signal<number | undefined> = computed(() => {
    const selectedMatch = this.selectedMatch();
    return selectedMatch
      ? this.state().matchCount - this.matches().indexOf(selectedMatch)
      : undefined;
  });
  readonly colors: Signal<SearchColors> = this.colorsSignal.asReadonly();
  /** Whether the search is limited to one command's output. */
  readonly isBlockSearchActive: Signal<boolean> = computed(() => {
    const searchState = this.state();
    return searchState.beginBufferLine !== undefined || searchState.endBufferLine !== undefined;
  });

  constructor(
    private readonly terminalSearchApi: TerminalSearchApi,
    private readonly destroyRef: DestroyRef,
  ) {
    this.terminalSearchApi.terminalSearchResult$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((terminalSearchResult) => this.applySearchResult(terminalSearchResult));

    this.terminalSearchApi.terminalSearchColorConfig$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((colorConfig) => {
        this.colorsSignal.set({
          match: cssColorsOf(colorConfig.match, DEFAULT_COLORS.match),
          activeMatch: cssColorsOf(colorConfig.activeMatch, DEFAULT_COLORS.activeMatch),
        });
      });

    this.terminalSearchApi.terminalSearchPanelRequest$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((terminalSearchPanelPayload) => {
        this.patchSearchState({
          activeTerminalId: terminalSearchPanelPayload.terminalId,
          beginBufferLine: terminalSearchPanelPayload.beginBufferLine,
          endBufferLine: terminalSearchPanelPayload.endBufferLine,
        });
        this.showSearchResults();
      });
  }

  submitSearchQuery(query: string): void {
    this.patchSearchState({ query, resultLineLimit: RESULT_PAGE_LINE_LIMIT });
    this.cancelPendingSearch();
    this.pendingSearchTimeoutHandle = setTimeout(() => {
      this.pendingSearchTimeoutHandle = undefined;
      this.searchInActiveTerminal(true);
    }, this.searchInputDebounceMilliseconds);
  }

  repeatSearch(): void {
    this.cancelPendingSearch();
    this.searchInActiveTerminal(true);
  }

  /** Lists older matching lines as well. The selection and the terminal stay where they are. */
  loadMoreSearchResults(): void {
    if (!this.state().hasMoreResults) {
      return;
    }

    this.patchSearchState({
      resultLineLimit: this.state().resultLineLimit + RESULT_PAGE_LINE_LIMIT,
    });
    this.cancelPendingSearch();
    this.searchInActiveTerminal(false);
  }

  toggleCaseSensitive(): void {
    this.patchSearchState({ caseSensitive: !this.state().caseSensitive });
    this.repeatSearch();
  }

  toggleRegularExpression(): void {
    this.patchSearchState({ regularExpression: !this.state().regularExpression });
    this.repeatSearch();
  }

  clearBlockSearch(): void {
    if (!this.isBlockSearchActive()) {
      return;
    }

    this.patchSearchState({ beginBufferLine: undefined, endBufferLine: undefined });
    this.repeatSearch();
  }

  /** Selects one match and shows it in the terminal. Without a match it is the line's first. */
  selectMatch(
    searchLine: TerminalSearchLineResultContract,
    match: TerminalSearchLineMatchContract | undefined = searchLine.matches.at(0),
  ): void {
    if (!match) {
      return;
    }

    this.explicitlySelectedMatchIdSignal.set(createSearchMatchId(searchLine, match));
    this.revealSelectedMatch(true);
  }

  /**
   * Goes one match on and shows it in the terminal: to the next older one (1)
   * or the next newer one (-1). Past the oldest listed match it loads more if
   * there are more, else it starts over at the other end. False when there is
   * no match to go from.
   */
  move(delta: 1 | -1): boolean {
    const matches = this.matches();
    const selectedMatch = this.selectedMatch();
    if (!selectedMatch) {
      return false;
    }

    const nextMatch = matches[matches.indexOf(selectedMatch) + delta];
    if (!nextMatch && this.state().hasMoreResults) {
      if (delta === 1) {
        this.loadMoreSearchResults();
      }
      return true;
    }

    this.explicitlySelectedMatchIdSignal.set((nextMatch ?? matches.at(delta === 1 ? 0 : -1))?.id);
    this.revealSelectedMatch(true);
    return true;
  }

  /** Scrolls the terminal to the selected match. */
  showSelectedMatch(): void {
    this.revealSelectedMatch(true);
  }

  handleSideMenuOpen(): void {
    const currentQuery = this.searchStateSignal().query;
    if (currentQuery.length > 0) {
      this.searchInActiveTerminal(true);
    }
  }

  handleSideMenuClose(): void {
    this.cancelPendingSearch();
    this.terminalSearchApi.requestSearchDecorationClear();
    this.searchStateSignal.set(initialTerminalSearchState);
    this.explicitlySelectedMatchIdSignal.set(undefined);
  }

  private cancelPendingSearch(): void {
    if (this.pendingSearchTimeoutHandle === undefined) {
      return;
    }

    clearTimeout(this.pendingSearchTimeoutHandle);
    this.pendingSearchTimeoutHandle = undefined;
  }

  private searchInActiveTerminal(scrollsWithAnswer: boolean): void {
    const activeTerminalId =
      this.searchStateSignal().activeTerminalId ?? this.terminalSearchApi.getFocusedTerminalId();
    this.patchSearchState({ activeTerminalId });
    if (!activeTerminalId) {
      this.showSearchResults();
      return;
    }

    this.scrollsWithNextAnswer = scrollsWithAnswer;
    const searchState = this.searchStateSignal();
    this.terminalSearchApi.requestSearch({
      terminalId: activeTerminalId,
      query: searchState.query,
      caseSensitive: searchState.caseSensitive,
      regularExpression: searchState.regularExpression,
      beginBufferLine: searchState.beginBufferLine,
      endBufferLine: searchState.endBufferLine,
      resultLineLimit: searchState.resultLineLimit,
    });
  }

  private applySearchResult(terminalSearchResult: TerminalSearchResultContract): void {
    if (!isAnswerToCurrentSearch(this.searchStateSignal(), terminalSearchResult)) {
      return;
    }

    this.showSearchResults(terminalSearchResult);
    // The terminal drew its highlights anew, so it has to be told the selected match again.
    this.revealSelectedMatch(this.scrollsWithNextAnswer);
    this.scrollsWithNextAnswer = false;
  }

  private revealSelectedMatch(scroll: boolean): void {
    const activeTerminalId = this.state().activeTerminalId;
    const selectedMatch = this.selectedMatch();
    if (!activeTerminalId || !selectedMatch) {
      return;
    }

    this.terminalSearchApi.requestReveal({
      terminalId: activeTerminalId,
      lineNumber: selectedMatch.line.lineNumber,
      matchStartIndex: selectedMatch.match.startIndex,
      scroll,
    });
  }

  /** Shows an answer; without one the list is empty. */
  private showSearchResults(
    answer: Pick<TerminalSearchResultContract, "lines" | "matchCount" | "hasMore"> = NO_MATCHES,
  ): void {
    // Pin the current selection first: it stays while the new list still has it.
    this.explicitlySelectedMatchIdSignal.set(this.selectedMatch()?.id);
    this.patchSearchState({
      results: answer.lines,
      matchCount: answer.matchCount,
      hasMoreResults: answer.hasMore,
    });
  }

  private patchSearchState(change: Partial<TerminalSearchState>): void {
    this.searchStateSignal.update((searchState) => ({ ...searchState, ...change }));
  }
}

/** The colours of a match as CSS values. */
interface MatchColors {
  readonly background: string;
  readonly border: string;
}

interface SearchColors {
  readonly match: MatchColors;
  readonly activeMatch: MatchColors;
}

/** What a theme gives when the settings name no colour. */
const DEFAULT_COLORS: SearchColors = {
  match: {
    background: "color-mix(in srgb, var(--highlight-color) var(--menu-opacity-ct2), transparent)",
    border: "var(--highlight-color)",
  },
  activeMatch: { background: "var(--highlight-color)", border: "var(--highlight-color)" },
};

const NO_MATCHES = { lines: [], matchCount: 0, hasMore: false };

/** The configured hex digits (the config mapper strips a `#`) as CSS colours; the default for a blank one. */
function cssColorsOf(
  configured: TerminalSearchMatchColorsContract | undefined,
  defaults: MatchColors,
): MatchColors {
  const cssHexColor = (hexDigits?: string) => (hexDigits?.trim() ? `#${hexDigits}` : undefined);
  return {
    background: cssHexColor(configured?.background) ?? defaults.background,
    border: cssHexColor(configured?.border) ?? defaults.border,
  };
}
