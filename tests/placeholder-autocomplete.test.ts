// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { attachPlaceholderAutocomplete } from '../src/popup/placeholder-autocomplete';
import { FILENAME_PLACEHOLDERS } from '../src/shared/post-process';

// Builds the field-with-popover DOM the filename-template and tags fields share,
// wires the widget, and returns handles plus the widget's own input hook.
function mount() {
  document.body.innerHTML = `
    <span class="field-with-popover">
      <input type="text" id="inp" class="field-input" />
      <div id="pop" class="placeholder-autocomplete" role="listbox" hidden></div>
    </span>`;
  const input = document.getElementById('inp') as HTMLInputElement;
  const popover = document.getElementById('pop') as HTMLDivElement;
  let selects = 0;
  const widget = attachPlaceholderAutocomplete({
    input,
    popover,
    placeholders: FILENAME_PLACEHOLDERS,
    onSelect: () => {
      selects += 1;
    },
  });
  // Mirror settings-form.ts: the input listener drives handleInput().
  input.addEventListener('input', () => widget.handleInput());
  const type = (value: string): void => {
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new Event('input'));
  };
  const options = (): string[] =>
    [...popover.querySelectorAll('.placeholder-autocomplete-item')].map((b) => b.textContent ?? '');
  return { input, popover, widget, type, options, selects: () => selects };
}

describe('placeholder autocomplete (filename template)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('stays closed until a `{` trigger is typed', () => {
    const { popover, type } = mount();
    type('handle');
    expect(popover.hidden).toBe(true);
  });

  it('opens with every filename placeholder when `{` is typed', () => {
    const { popover, type, options } = mount();
    type('{');
    expect(popover.hidden).toBe(false);
    expect(options()).toEqual(FILENAME_PLACEHOLDERS.map((p) => `{${p}}`));
  });

  it('filters the list by the fragment after `{`', () => {
    const { type, options } = mount();
    type('{da');
    // `date` and `datetime` both start with "da"; nothing else does.
    expect(options()).toEqual(['{date}', '{datetime}']);
  });

  it('closes once the placeholder is closed with `}`', () => {
    const { popover, type } = mount();
    type('{date}');
    expect(popover.hidden).toBe(true);
  });

  it('inserts the chosen placeholder and fires onSelect on Enter', () => {
    const { input, popover, type, selects } = mount();
    type('{ha');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(input.value).toBe('{handle}');
    expect(popover.hidden).toBe(true);
    expect(selects()).toBe(1);
  });

  it('maintains combobox ARIA attributes and active descendant during keyboard navigation', () => {
    const { input, popover, type } = mount();
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-controls')).toBe('pop');
    expect(input.getAttribute('aria-expanded')).toBe('false');

    type('{da');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const items = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(items).toHaveLength(2);
    expect(items[0].getAttribute('aria-selected')).toBe('true');
    expect(items[1].getAttribute('aria-selected')).toBe('false');
    expect(input.getAttribute('aria-activedescendant')).toBe(items[0].id);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const updated = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(updated[0].getAttribute('aria-selected')).toBe('false');
    expect(updated[1].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(updated[1].id);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popover.hidden).toBe(true);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  });
});
