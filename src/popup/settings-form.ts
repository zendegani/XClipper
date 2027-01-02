// Settings view controller: owns persisted Settings load/read/persist and
// Settings-view controls only (plus the in-memory frontmatter field maps).
// Main-view Single and Batch controls live in single.ts and batch.ts and
// update their slices of Settings through the direct setters exposed here.

import {
  loadSettings,
  saveSettings,
  DEFAULT_SETTINGS,
  type FieldMap,
  type Settings,
  type BatchFormat,
  type BatchOutput,
} from '../shared/settings';
import {
  buildFilename,
  applyTagsTemplate,
  FRONTMATTER_FIELDS_DEFAULT,
  FRONTMATTER_FIELDS_OBSIDIAN,
  DEFAULT_TAGS_TEMPLATE,
  FILENAME_PLACEHOLDERS,
} from '../shared/post-process';
import { resetHistory } from '../shared/export-ledger';
import { attachPlaceholderAutocomplete } from './placeholder-autocomplete';
import type { PopupDom } from './dom';
import { t } from './i18n';
import { SURFACE_PRIORITY, type SurfaceStack } from './surfaces';

// The Off / Images / Media control is presentation over two stored booleans
// (`downloadImages` + `saveVideos`), not a setting of its own — see
// Settings.saveVideos for why the pair can't collapse into one key.
export type SaveLocal = 'off' | 'images' | 'media';

export function parseSaveLocal(val: string): SaveLocal {
  if (val === 'media' || val === 'images') return val;
  return 'off';
}

export function saveLocalFromSettings(
  settings: Pick<Settings, 'downloadImages' | 'saveVideos'>
): SaveLocal {
  if (!settings.downloadImages) return 'off';
  return settings.saveVideos ? 'media' : 'images';
}

const PREVIEW_SAMPLE = {
  type: 'thread' as const,
  author: { name: 'Jane Doe', handle: '@janedoe' },
  markdown: '# Jane Doe (@janedoe)\n\nThe quick brown fox jumps over the lazy dog.',
  sourceUrl: 'https://x.com/janedoe/status/1234567890',
  date: '2026-05-19T14:30:00.000Z',
  tweetId: '1234567890',
};

export interface SettingsFormCallbacks {
  onLoaded?: (settings: Settings) => void;
  onRepostsChanged?: (includeReposts: boolean) => void;
  onLedgerReset?: () => void;
  onBatchZipChanged?: (batchZip: boolean) => void;
}

export function createSettingsForm(
  dom: PopupDom,
  surfaces: SurfaceStack,
  callbacks: SettingsFormCallbacks,
  signal: AbortSignal
) {
  const {
    doc,
    chkZip,
    helpDisclosureToggles,
    chkMetadata,
    chkCloseTab,
    chkInlineCopies,
    chkShowInline,
    chkInlineStats,
    chkIncludeReposts,
    chkObsidianFriendly,
    txtObsidianVault,
    txtDownloadFolder,
    txtObsidianFolder,
    txtObsidianTags,
    txtFilenameTemplate,
    tagsPreview,
    btnTagsReset,
    tagsAutocomplete,
    tagsFieldContainer,
    filenamePreview,
    filenameAutocomplete,
    btnSettingsResetAll,
    settingsResetConfirm,
    btnSettingsResetConfirm,
    btnSettingsResetCancel,
    settingsResetStatus,
    sectionDetailsById,
    fieldCheckboxes,
    fmPickerLists,
    fmPicker,
    fmPickerSelectAllButtons,
  } = dom;

  // In-memory snapshot of field selections and main-view persisted settings.
  // Checkbox `checked` state mirrors whichever frontmatter mode is currently
  // visible; the other mode's choices stay intact here when toggling Obsidian.
  let frontmatterFields: FieldMap = { ...DEFAULT_SETTINGS.frontmatterFields };
  let frontmatterFieldsObsidian: FieldMap = { ...DEFAULT_SETTINGS.frontmatterFieldsObsidian };
  let settingsSectionsOpen: string[] = [...DEFAULT_SETTINGS.settingsSectionsOpen];
  let saveLocal: SaveLocal = saveLocalFromSettings(DEFAULT_SETTINGS);
  let singleFormat: BatchFormat = DEFAULT_SETTINGS.singleFormat;
  let batchFormat: BatchFormat = DEFAULT_SETTINGS.batchFormat;
  let batchOutput: BatchOutput = DEFAULT_SETTINGS.batchOutput;

  // Suppress the `toggle` listener while we programmatically open/close on load.
  let sectionsSyncing = false;

  function readSettings(): Settings {
    return {
      downloadImages: saveLocal !== 'off',
      saveVideos: saveLocal === 'media',
      includeMetadata: chkMetadata.checked,
      closeTabAfterExport: chkCloseTab.checked,
      inlineButtonCopies: chkInlineCopies.checked,
      showInlineButton: chkShowInline.checked,
      inlineStats: chkInlineStats.checked,
      includeReposts: chkIncludeReposts.checked,
      obsidianFriendly: chkObsidianFriendly.checked,
      obsidianVault: txtObsidianVault.value.trim(),
      obsidianFolder: txtObsidianFolder.value.trim(),
      obsidianTagsTemplate: txtObsidianTags.value.trim(),
      downloadFolder: txtDownloadFolder.value.trim(),
      filenameTemplate: txtFilenameTemplate.value.trim(),
      singleFormat,
      batchFormat,
      batchOutput,
      batchZip: chkZip.checked,
      frontmatterFields,
      frontmatterFieldsObsidian,
      settingsSectionsOpen,
    };
  }

  function persistAll(): void {
    saveSettings(readSettings());
  }

  // ─── Direct setters for main-view persisted slices ──────────────────

  function setSingleFormat(format: BatchFormat): void {
    singleFormat = format;
    persistAll();
  }

  function setBatchFormat(format: BatchFormat): void {
    batchFormat = format;
    if (format === 'csv') batchOutput = 'combined';
    persistAll();
  }

  function setBatchOutput(output: BatchOutput): void {
    batchOutput = output;
    persistAll();
  }

  function setBatchZip(enabled: boolean): void {
    chkZip.checked = enabled;
    persistAll();
    callbacks.onBatchZipChanged?.(enabled);
  }

  function setSaveLocal(value: SaveLocal): void {
    saveLocal = value;
    persistAll();
  }

  // ─── Settings-view control helpers ──────────────────────────────────

  function updateInlineCopiesEnabled(): void {
    const enabled = chkShowInline.checked;
    chkInlineCopies.disabled = !enabled;
    chkInlineCopies.closest('.xc-toggle-row')?.classList.toggle('disabled', !enabled);
  }

  function syncSectionDom(): void {
    sectionsSyncing = true;
    for (const [id, el] of sectionDetailsById) {
      el.open = settingsSectionsOpen.includes(id);
    }
    sectionsSyncing = false;
  }

  function handleSectionToggle(id: string, opened: boolean): void {
    if (sectionsSyncing) return;
    if (opened) {
      if (!settingsSectionsOpen.includes(id)) {
        settingsSectionsOpen = [...settingsSectionsOpen, id];
      }
    } else {
      settingsSectionsOpen = settingsSectionsOpen.filter((x) => x !== id);
    }
    persistAll();
  }

  function syncFieldCheckboxes(): void {
    for (const cb of fieldCheckboxes) {
      const mode = cb.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
      const field = cb.dataset.field || '';
      const map = mode === 'obsidian' ? frontmatterFieldsObsidian : frontmatterFields;
      cb.checked = map[field] !== false;
    }
  }

  function updateFieldPickerMode(): void {
    const obsidian = chkObsidianFriendly.checked;
    fmPickerLists.forEach((list) => {
      const mode = list.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
      list.hidden = (mode === 'obsidian') !== obsidian;
    });
  }

  // Grey out the whole picker when Include metadata is off — without
  // frontmatter there's nothing to filter, and a live-looking control would
  // suggest otherwise.
  function updateFieldPickerEnabled(): void {
    const enabled = chkMetadata.checked;
    const repostsOn = chkIncludeReposts.checked;
    fmPicker?.classList.toggle('disabled', !enabled);
    fieldCheckboxes.forEach((cb) => {
      const repostField = cb.dataset.field === 'reposted_by' || cb.dataset.field === 'reposted_at';
      // Grey these two while Include reposts is off. Their saved on/off stays.
      cb.disabled = !enabled || (repostField && !repostsOn);
    });
    fmPickerSelectAllButtons.forEach((btn) => {
      btn.disabled = !enabled;
    });
  }

  function updateFilenamePreview(): void {
    if (!filenamePreview) return;
    const template = txtFilenameTemplate.value.trim();
    const preview = buildFilename(PREVIEW_SAMPLE, template);
    filenamePreview.textContent = preview;
    filenamePreview.title = preview;
  }

  function updateTagsTemplateEnabled(): void {
    if (!tagsFieldContainer) return;
    const enabled =
      chkObsidianFriendly.checked &&
      chkMetadata.checked &&
      frontmatterFieldsObsidian.tags !== false;
    tagsFieldContainer.classList.toggle('disabled', !enabled);
    txtObsidianTags.disabled = !enabled;
    btnTagsReset.disabled = !enabled;
  }

  function dismissSettingsResetConfirm(restoreFocus: boolean): void {
    if (!settingsResetConfirm || settingsResetConfirm.classList.contains('hidden')) return;
    settingsResetConfirm.classList.add('hidden');
    if (restoreFocus) btnSettingsResetAll?.focus();
  }

  function updateTagsPreview(): void {
    if (!tagsPreview) return;
    const template = txtObsidianTags.value.trim() || DEFAULT_TAGS_TEMPLATE;
    const tags = applyTagsTemplate(template, PREVIEW_SAMPLE);
    tagsPreview.replaceChildren(
      ...tags.map((tag) => {
        const chip = doc.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = `#${tag}`;
        chip.title = `#${tag}`;
        return chip;
      })
    );
  }

  // Restores persisted settings into the form and wires Settings controls back
  // to storage. Call once on popup mount.
  function init(): void {
    surfaces.register({
      scope: 'settings',
      priority: SURFACE_PRIORITY.settingsResetConfirm,
      isOpen: () =>
        Boolean(settingsResetConfirm && !settingsResetConfirm.classList.contains('hidden')),
      dismiss: dismissSettingsResetConfirm,
    });

    loadSettings().then((settings) => {
      if (signal.aborted) return;
      saveLocal = saveLocalFromSettings(settings);
      singleFormat = settings.singleFormat;
      batchFormat = settings.batchFormat;
      batchOutput = settings.batchFormat === 'csv' ? 'combined' : settings.batchOutput;

      chkMetadata.checked = settings.includeMetadata;
      chkCloseTab.checked = settings.closeTabAfterExport;
      chkInlineCopies.checked = settings.inlineButtonCopies;
      chkShowInline.checked = settings.showInlineButton;
      chkInlineStats.checked = settings.inlineStats;
      chkIncludeReposts.checked = settings.includeReposts;
      chkObsidianFriendly.checked = settings.obsidianFriendly;
      txtObsidianVault.value = settings.obsidianVault;
      txtObsidianFolder.value = settings.obsidianFolder;
      txtObsidianTags.value = settings.obsidianTagsTemplate;
      txtDownloadFolder.value = settings.downloadFolder;
      txtFilenameTemplate.value = settings.filenameTemplate;
      chkZip.checked = settings.batchZip;

      frontmatterFields = { ...settings.frontmatterFields };
      frontmatterFieldsObsidian = { ...settings.frontmatterFieldsObsidian };
      settingsSectionsOpen = [...settings.settingsSectionsOpen];

      syncSectionDom();
      syncFieldCheckboxes();
      updateFieldPickerMode();
      updateFieldPickerEnabled();
      updateFilenamePreview();
      updateInlineCopiesEnabled();
      updateTagsTemplateEnabled();
      updateTagsPreview();

      callbacks.onLoaded?.(settings);
    });

    // ─── Collapsible sections ───
    sectionDetailsById.forEach((el, id) => {
      el.addEventListener('toggle', () => handleSectionToggle(id, el.open), { signal });
    });

    // ─── Frontmatter field picker ───
    fieldCheckboxes.forEach((cb) => {
      cb.addEventListener(
        'change',
        () => {
          const mode = cb.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
          const field = cb.dataset.field || '';
          if (!field) return;
          const map = mode === 'obsidian' ? frontmatterFieldsObsidian : frontmatterFields;
          map[field] = cb.checked;
          if (mode === 'obsidian' && field === 'tags') updateTagsTemplateEnabled();
          persistAll();
        },
        { signal }
      );
    });

    fmPickerSelectAllButtons.forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const mode = btn.dataset.mode === 'obsidian' ? 'obsidian' : 'default';
          const keys =
            mode === 'obsidian' ? FRONTMATTER_FIELDS_OBSIDIAN : FRONTMATTER_FIELDS_DEFAULT;
          const map = mode === 'obsidian' ? frontmatterFieldsObsidian : frontmatterFields;
          for (const key of keys) map[key] = true;
          syncFieldCheckboxes();
          if (mode === 'obsidian') updateTagsTemplateEnabled();
          persistAll();
        },
        { signal }
      );
    });

    const wireAutocompleteInput = (
      input: HTMLInputElement,
      widget: ReturnType<typeof attachPlaceholderAutocomplete>,
      onInput: () => void
    ): void => {
      let blurTimer: ReturnType<typeof setTimeout> | undefined;
      const cancelBlur = (): void => {
        if (blurTimer !== undefined) {
          clearTimeout(blurTimer);
          blurTimer = undefined;
        }
      };
      signal.addEventListener('abort', cancelBlur, { once: true });
      input.addEventListener('focus', cancelBlur, { signal });
      input.addEventListener(
        'input',
        () => {
          cancelBlur();
          onInput();
          widget.handleInput();
        },
        { signal }
      );
      input.addEventListener('change', persistAll, { signal });
      input.addEventListener(
        'blur',
        () => {
          // Delay just enough to let an autocomplete click register before the popover
          // is forced shut by the blur.
          cancelBlur();
          blurTimer = setTimeout(() => {
            blurTimer = undefined;
            if (signal.aborted) return;
            widget.close();
            persistAll();
          }, 120);
        },
        { signal }
      );
    };

    const tagsAutocompleteWidget = attachPlaceholderAutocomplete({
      input: txtObsidianTags,
      popover: tagsAutocomplete,
      placeholders: FILENAME_PLACEHOLDERS,
      onSelect: () => {
        updateTagsPreview();
        persistAll();
      },
      signal,
    });
    wireAutocompleteInput(txtObsidianTags, tagsAutocompleteWidget, updateTagsPreview);

    btnTagsReset.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        txtObsidianTags.value = '';
        updateTagsPreview();
        tagsAutocompleteWidget.close();
        persistAll();
      },
      { signal }
    );

    const filenameAutocompleteWidget = attachPlaceholderAutocomplete({
      input: txtFilenameTemplate,
      popover: filenameAutocomplete,
      placeholders: FILENAME_PLACEHOLDERS,
      onSelect: () => {
        updateFilenamePreview();
        persistAll();
      },
      signal,
    });
    wireAutocompleteInput(txtFilenameTemplate, filenameAutocompleteWidget, updateFilenamePreview);

    // ─── Plain change/blur persistence for Settings controls ───
    chkZip.addEventListener(
      'change',
      () => {
        persistAll();
        callbacks.onBatchZipChanged?.(chkZip.checked);
      },
      { signal }
    );
    chkMetadata.addEventListener(
      'change',
      () => {
        // Mirror of the Obsidian-friendly → metadata rule: if metadata goes off,
        // Obsidian-friendly has nothing to reshape, so flip it off too.
        if (!chkMetadata.checked && chkObsidianFriendly.checked) {
          chkObsidianFriendly.checked = false;
          updateFieldPickerMode();
        }
        updateFieldPickerEnabled();
        updateTagsTemplateEnabled();
        persistAll();
      },
      { signal }
    );
    chkCloseTab.addEventListener('change', persistAll, { signal });
    chkInlineCopies.addEventListener('change', persistAll, { signal });
    chkShowInline.addEventListener(
      'change',
      () => {
        updateInlineCopiesEnabled();
        persistAll();
      },
      { signal }
    );
    chkInlineStats.addEventListener('change', persistAll, { signal });
    chkIncludeReposts.addEventListener(
      'change',
      () => {
        updateFieldPickerEnabled();
        persistAll();
        callbacks.onRepostsChanged?.(chkIncludeReposts.checked);
      },
      { signal }
    );
    chkObsidianFriendly.addEventListener(
      'change',
      () => {
        // Obsidian-friendly only reshapes the frontmatter — turning it on while
        // Include metadata is off would leave nothing to reshape. Flip metadata on
        // alongside so the toggle does the obviously-intended thing.
        if (chkObsidianFriendly.checked && !chkMetadata.checked) {
          chkMetadata.checked = true;
          updateFieldPickerEnabled();
        }
        updateFieldPickerMode();
        updateTagsTemplateEnabled();
        persistAll();
      },
      { signal }
    );
    txtObsidianVault.addEventListener('change', persistAll, { signal });
    txtObsidianVault.addEventListener('blur', persistAll, { signal });
    txtDownloadFolder.addEventListener('change', persistAll, { signal });
    txtDownloadFolder.addEventListener('blur', persistAll, { signal });
    txtObsidianFolder.addEventListener('change', persistAll, { signal });
    txtObsidianFolder.addEventListener('blur', persistAll, { signal });

    // ─── Accessible inline placeholder disclosures ───
    for (const { button, panel } of helpDisclosureToggles) {
      button.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          const willOpen = panel.hidden;
          panel.hidden = !willOpen;
          button.setAttribute('aria-expanded', String(willOpen));
        },
        { signal }
      );
    }

    // ─── Settings Export ledger: global Reset all sources ───
    btnSettingsResetAll?.addEventListener(
      'click',
      () => {
        settingsResetStatus?.classList.add('hidden');
        settingsResetConfirm?.classList.remove('hidden');
        btnSettingsResetCancel?.focus();
      },
      { signal }
    );
    btnSettingsResetCancel?.addEventListener(
      'click',
      () => {
        dismissSettingsResetConfirm(true);
      },
      { signal }
    );
    btnSettingsResetConfirm?.addEventListener(
      'click',
      () => {
        settingsResetConfirm?.classList.add('hidden');
        void (async () => {
          try {
            await resetHistory();
            if (signal.aborted) return;
            if (settingsResetStatus) {
              settingsResetStatus.textContent = t(
                'settings_reset_done',
                'All Export ledgers cleared.'
              );
              settingsResetStatus.classList.remove('hidden');
            }
            callbacks.onLedgerReset?.();
          } catch {
            // storage failure — avoid claiming ledgers were cleared
          } finally {
            if (!signal.aborted) btnSettingsResetAll?.focus();
          }
        })();
      },
      { signal }
    );
  }

  return {
    init,
    readSettings,
    setSingleFormat,
    setBatchFormat,
    setBatchOutput,
    setBatchZip,
    setSaveLocal,
  };
}
