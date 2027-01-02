import { computed, DestroyRef, Injectable, Signal, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { TerminalSearchApi } from "@cogno/core/api/terminal-search-api";
import {
  TerminalSearchLineMatchContract,
  TerminalSearchLineResultContract,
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
  private readonly defaultMatchBackgroundColor =
    "color-mix(in srgb, var(--highlight-color) var(--menu-opacity-ct2), transparent)";
  private readonly defaultMatchBorderColor = "var(--highlight-color)";
  private readonly searchStateSignal = signal<TerminalSearchState>(initialTerminalSearchState);
  private readonly explicitlySelectedMatchIdSignal = signal<string | undefined>(undefined);
  private readonly matchBackgroundColorSignal = signal<string>(this.defaultMatchBackgroundColor);
  private readonly matchBorderColorSignal = signal<string>(this.defaultMatchBorderColor);
  private readonly activeMatchBackgroundColorSignal = signal<string>(this.defaultMatchBorderColor);
  private readonly activeMatchBorderColorSignal = signal<string>(this.defaultMatchBorderColor);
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
  readonly selectedMatchId: Signal<string | undefined> = computed(() => {
    const matches = this.matches();
    const explicitlySelectedMatchId = this.explicitlySelectedMatchIdSignal();
    return explicitlySelectedMatchId !== undefined &&
      matches.some((match) => match.id === explicitlySelectedMatchId)
      ? explicitlySelectedMatchId
      : matches.at(0)?.id;
  });
  /** Which match is selected, counted from the oldest: the 3 in "3 of 17". */
  readonly selectedMatchNumber: Signal<number | undefined> = computed(() => {
    const selectedIndex = this.selectedMatchIndex();
    return selectedIndex < 0 ? undefined : this.state().matchCount - selectedIndex;
  });
  readonly matchBackgroundColor: Signal<string> = this.matchBackgroundColorSignal.asReadonly();
  readonly matchBorderColor: Signal<string> = this.matchBorderColorSignal.asReadonly();
  readonly activeMatchBackgroundColor: Signal<string> =
    this.activeMatchBackgroundColorSignal.asReadonly();
  readonly activeMatchBorderColor: Signal<string> = this.activeMatchBorderColorSignal.asReadonly();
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
        this.matchBackgroundColorSignal.set(
          cssHexColor(colorConfig.matchBackgroundColor) ?? this.defaultMatchBackgroundColor,
        );
        this.matchBorderColorSignal.set(
          cssHexColor(colorConfig.matchBorderColor) ?? this.defaultMatchBorderColor,
        );
        this.activeMatchBackgroundColorSignal.set(
          cssHexColor(colorConfig.activeMatchBackgroundColor) ?? this.defaultMatchBorderColor,
        );
        this.activeMatchBorderColorSignal.set(
          cssHexColor(colorConfig.activeMatchBorderColor) ?? this.defaultMatchBorderColor,
        );
      });

    this.terminalSearchApi.terminalSearchPanelRequest$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((terminalSearchPanelPayload) => {
        this.patchSearchState({
          activeTerminalId: terminalSearchPanelPayload.terminalId,
          beginBufferLine: terminalSearchPanelPayload.beginBufferLine,
          endBufferLine: terminalSearchPanelPayload.endBufferLine,
        });
        this.showSearchResults([], 0, false);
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
   * there are more, else it starts over at the other end.
   */
  move(delta: 1 | -1): void {
    const matches = this.matches();
    const selectedIndex = this.selectedMatchIndex();
    if (selectedIndex < 0) {
      return;
    }

    const nextIndex = selectedIndex + delta;
    if (nextIndex >= 0 && nextIndex < matches.length) {
      this.explicitlySelectedMatchIdSignal.set(matches[nextIndex].id);
    } else if (this.state().hasMoreResults) {
      if (delta === 1) {
        this.loadMoreSearchResults();
      }
      return;
    } else {
      this.explicitlySelectedMatchIdSignal.set(matches.at(delta === 1 ? 0 : -1)?.id);
    }
    this.revealSelectedMatch(true);
  }

  hasMatches(): boolean {
    return this.matches().length > 0;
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
    this.scrollsWithNextAnswer = false;
  }

  private selectedMatchIndex(): number {
    const selectedMatchId = this.selectedMatchId();
    return this.matches().findIndex((match) => match.id === selectedMatchId);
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
      this.showSearchResults([], 0, false);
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

    this.showSearchResults(
      terminalSearchResult.lines,
      terminalSearchResult.matchCount,
      terminalSearchResult.hasMore,
    );
    // The terminal drew its highlights anew, so it has to be told the selected match again.
    this.revealSelectedMatch(this.scrollsWithNextAnswer);
    this.scrollsWithNextAnswer = false;
  }

  private revealSelectedMatch(scroll: boolean): void {
    const activeTerminalId = this.state().activeTerminalId;
    const selectedMatch = this.matches()[this.selectedMatchIndex()];
    if (!activeTerminalId || !selectedMatch) {
      return;
    }

    this.terminalSearchApi.requestReveal({
      terminalId: activeTerminalId,
      lineNumber: selectedMatch.lineNumber,
      matchStartIndex: selectedMatch.matchStartIndex,
      scroll,
    });
  }

  private showSearchResults(
    results: ReadonlyArray<TerminalSearchLineResultContract>,
    matchCount: number,
    hasMoreResults: boolean,
  ): void {
    // Pin the current selection first: it stays while the new list still has it.
    this.explicitlySelectedMatchIdSignal.set(this.selectedMatchId());
    this.patchSearchState({ results, matchCount, hasMoreResults });
  }

  private patchSearchState(change: Partial<TerminalSearchState>): void {
    this.searchStateSignal.update((searchState) => ({ ...searchState, ...change }));
  }
}

/** The configured hex digits (the config mapper strips a `#`) as a CSS color; none for blank. */
function cssHexColor(hexDigits?: string): string | undefined {
  return hexDigits?.trim() ? `#${hexDigits}` : undefined;
}
