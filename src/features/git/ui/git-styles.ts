/** Styles the parts of the git panel share: rows, section headers, badges, inputs. */
export const GIT_SHARED_STYLES = `
  :host {
    --git-subtle: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
    /* The hover of the other side lists, e.g. the command palette. */
    --git-hover: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color));
    --git-border: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color));
    --git-selected: color-mix(in srgb, var(--highlight-color) var(--menu-opacity-ct2), transparent);
    /* Conflicts are a warning, in one colour everywhere: files, WIP header, graph row. */
    --git-conflict: var(--color-warning);
    /* Two sizes only: the text, and everything secondary (headers, counts, meta). */
    --git-font-small: 0.85em;
    --git-row-height: 26px;
    --git-gutter: 0.5rem;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-height: var(--git-row-height);
    padding: 0 var(--git-gutter);
    cursor: default;
    white-space: nowrap;
  }
  .row:hover { background: var(--git-hover); }
  .row.selected { background: var(--git-selected); }

  .section-header {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-height: var(--git-row-height);
    padding: 0 var(--git-gutter);
    box-sizing: border-box;
    color: var(--git-subtle);
    font-size: var(--git-font-small);
    /* A tight line box: the capitals sit on the icons' centre instead of above it. */
    line-height: 1;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    user-select: none;
  }
  /* Takes the free space of a row, pushing what follows to the end. */
  .grow { flex: 1; }

  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    background: none;
    border: none;
    padding: 0;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
  }
  /* The icons are as tall as the capitals; flex centres both on the same line. */
  .section-header .small-icon { width: 13px; height: 13px; }
  /* The header is already small; a small button in it keeps that size instead of shrinking again. */
  .section-header .button.small { font-size: inherit; }

  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .subtle { color: var(--git-subtle); }
  /* Above a list that does not show everything. */
  .cut-note {
    padding: 0.25rem var(--git-gutter);
    font-size: var(--git-font-small);
    color: var(--git-subtle);
  }
  .small { font-size: var(--git-font-small); }
  .mono { font-family: var(--font-mono, monospace); font-size: var(--git-font-small); }

  .panel-header {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 32px;
    padding: 0 var(--git-gutter);
    border-bottom: 1px solid var(--git-border);
  }

  /* Small enough for a section header, with square-ish corners rather than a pill. */
  .button.small {
    padding: 0.25rem 0.6rem;
    white-space: nowrap;
    border-radius: 3px;
    font-size: var(--git-font-small);
    text-transform: none;
    letter-spacing: normal;
  }

  /* Stage, unstage and discard look alike at rest; discard takes the error colour only under
     the pointer, as it cannot be undone. The commit itself is a filled button. */
  .button.discard:hover:not(:disabled),
  .button.danger:hover:not(:disabled) {
    color: var(--color-error);
    border-color: color-mix(in srgb, var(--color-error) 60%, transparent);
    background: color-mix(in srgb, var(--color-error) 12%, var(--background-color));
  }
  /* What throws work away for good (Abort Merge) has it at rest too. */
  .button.danger {
    color: var(--color-error);
    border-color: color-mix(in srgb, var(--color-error) 60%, transparent);
  }
  .button.commit {
    color: var(--background-color);
    border-color: transparent;
    background: var(--color-success);
  }
  .button.commit:hover:not(:disabled) {
    border-color: transparent;
    background: color-mix(in srgb, var(--color-success) 85%, var(--foreground-color));
  }
  .commit-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
  }
  .commit-button app-action-icon { width: 1rem; height: 1rem; }
  .commit-actions { display: flex; gap: 0.4rem; }
  .commit-actions .button { flex: 1 1 0; }

  /* A commit message being written, in the commit form and in place of the last commit's:
     summary and description as one field, as in GitKraken - one frame around both, the
     summary larger than the description. */
  .message-fields {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    padding: 0.4rem 0.5rem;
    background: var(--background-color);
    border: 1px solid var(--git-border);
    border-radius: var(--button-border-radius);
  }
  .message-fields:focus-within { border-color: var(--highlight-color); }
  .message-fields .summary, .message-fields .description {
    padding: 0;
    border: none;
    outline: none;
    background: none;
    color: var(--foreground-color);
    font: inherit;
  }
  .message-fields .summary { font-size: 1.1em; }
  .message-fields .description {
    height: 64px;
    font-size: var(--git-font-small);
    resize: none;
  }

  .icon-button app-icon, .icon-button app-spinner { width: 1rem; height: 1rem; }
  .small-icon { width: 14px; height: 14px; flex: 0 0 auto; }
  .icon-button:disabled { opacity: 0.3; }

  .row-action {
    flex: 0 0 auto;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0.2rem;
    color: var(--git-subtle);
    visibility: hidden;
  }
  .row:hover .row-action, .row.selected .row-action { visibility: visible; }
  .row-action:hover { color: var(--foreground-color); }

  .status-edited { color: var(--color-yellow); }
  .status-added { color: var(--color-green); }
  .status-removed { color: var(--color-red); }
  .status-conflict { color: var(--git-conflict); }

  .text-input {
    width: 100%;
    box-sizing: border-box;
    background: var(--background-color);
    color: var(--foreground-color);
    border: 1px solid var(--git-border);
    border-radius: var(--button-border-radius);
    padding: 0.3rem 0.5rem;
    font: inherit;
  }
  .text-input:focus { outline: none; border-color: var(--highlight-color); }

  .empty {
    padding: 1rem 0.75rem;
    color: var(--git-subtle);
    font-style: italic;
    text-align: center;
  }

`;
