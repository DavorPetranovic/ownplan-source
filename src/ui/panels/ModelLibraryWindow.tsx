/**
 * Floating **Model Library** window (File ▸ Model Library…): free 3D models
 * from the Worker (`/api/library`), grouped by category. Place downloads the
 * entry's zip and hands it to the same import path as File ▸ Import 3D Model,
 * so the model hangs on the cursor. The owner also adds and deletes entries.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { IMPORT_ACCEPT } from '@state/import3d/importers';
import { canPlaceModel } from '@state/slices/importedModels';
import { FloatingPalette } from '../FloatingPalette';
import {
  deleteLibraryModel,
  fetchLibrary,
  fetchLibraryModel,
  formatSize,
  groupByCategory,
  suggestedName,
  uploadLibraryModel,
  zipForLibrary,
  type LibraryItem,
} from './modelLibrary';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The owner's add form: files, name, category. */
const AddModel = ({ categories, onAdded }: { categories: string[]; onAdded: () => void }) => {
  const setNotice = useStore((s) => s.setNotice);
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    setBusy(true);
    try {
      await uploadLibraryModel(await zipForLibrary(files), name.trim(), category.trim());
      setFiles([]);
      setName('');
      if (input.current) input.current.value = '';
      onAdded();
    } catch (err) {
      setNotice(message(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="account-section">
      <summary>Add model…</summary>
      <input
        ref={input}
        type="file"
        multiple
        accept={IMPORT_ACCEPT}
        aria-label="Model files"
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])];
          setFiles(picked);
          if (!name.trim()) setName(suggestedName(picked));
        }}
      />
      <label className="settings-field">
        <span>Name</span>
        <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="settings-field">
        <span>Category</span>
        <input value={category} maxLength={40} list="model-library-categories" onChange={(e) => setCategory(e.target.value)} />
      </label>
      <datalist id="model-library-categories">
        {categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <button className="tool-btn" disabled={busy || files.length === 0 || !name.trim() || !category.trim()} onClick={() => void add()}>
        {busy ? 'Uploading…' : 'Add'}
      </button>
    </details>
  );
};

export const ModelLibraryWindow = ({ onClose }: { onClose: () => void }) => {
  const isOwner = useStore((s) => s.loggedIn && s.role === 'owner');
  const importModelFromFiles = useStore((s) => s.importModelFromFiles);
  // Import 3D Model's rule: the window stays open in any space, Place does not.
  const canPlace = useStore(canPlaceModel);
  const setNotice = useStore((s) => s.setNotice);
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const reload = useCallback(() => {
    setLoadError(null);
    fetchLibrary().then(setItems, (err) => setLoadError(message(err)));
  }, []);
  useEffect(reload, [reload]);

  const place = async (item: LibraryItem) => {
    if (busyId || !canPlaceModel(useStore.getState())) return;
    setBusyId(item.id);
    try {
      const zip = await fetchLibraryModel(item);
      // The space may have changed during the download.
      if (!canPlaceModel(useStore.getState())) return;
      await importModelFromFiles([zip]);
    } catch (err) {
      setNotice(message(err));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (item: LibraryItem) => {
    if (!window.confirm(`Delete "${item.name}" from the library?`)) return;
    try {
      await deleteLibraryModel(item.id);
      reload();
    } catch (err) {
      setNotice(message(err));
    }
  };

  const groups = groupByCategory(items ?? []);

  return (
    <FloatingPalette
      title="Model Library"
      storageKey="cadd.modelLibraryWindow.rect"
      defaultRect={{ x: 360, y: 140, w: 340, h: 420 }}
      minW={260}
      minH={200}
      onClose={onClose}
    >
      <div className="model-library">
        {loadError && <p className="model-library-empty">{loadError}</p>}
        {!loadError && items === null && <p className="model-library-empty">Loading…</p>}
        {items !== null && items.length === 0 && <p className="model-library-empty">No models yet.</p>}
        {groups.map(([category, list]) => (
          <section key={category} className="model-library-group">
            <div className="settings-title">{category}</div>
            <ul className="model-library-list">
              {list.map((item) => (
                <li key={item.id} data-testid={`library-row-${item.id}`}>
                  <span className="model-library-name" title={item.name}>
                    {item.name}
                  </span>
                  <span className="model-library-size">{formatSize(item.bytes)}</span>
                  <span className="model-library-actions">
                    <button className="tool-btn" disabled={busyId !== null || !canPlace} onClick={() => void place(item)}>
                      {busyId === item.id ? 'Loading…' : 'Place'}
                    </button>
                    {isOwner && (
                      <button className="tool-btn" title="Delete from the library" aria-label={`Delete ${item.name}`} onClick={() => void remove(item)}>
                        {'×'}
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {isOwner && <AddModel categories={groups.map(([c]) => c)} onAdded={reload} />}
      </div>
    </FloatingPalette>
  );
};
