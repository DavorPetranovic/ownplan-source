/**
 * Project Information slice. Named project-level fields ("Project Name",
 * "Client", …) stored in the model (persisted + undoable) and editable from the
 * File ▸ Project Information… window. Entries are referenceable from text
 * annotations as autotext — `{{Project Name}}` resolves to the entry's value
 * (see `core/annotation/autotext.ts`). `showProjectInfo` is the transient
 * floating-window open flag.
 */
import { makeId } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type ProjectInfoSlice = Pick<
  AppState,
  'showProjectInfo' | 'toggleProjectInfo' | 'addProjectInfo' | 'updateProjectInfo' | 'deleteProjectInfo'
>;

export const createProjectInfoSlice: StoreSlice<ProjectInfoSlice> = (set, _get, commit) => ({
  showProjectInfo: false,
  toggleProjectInfo: () => set((s) => ({ showProjectInfo: !s.showProjectInfo })),

  addProjectInfo: (name, value) => {
    const id = makeId('pi');
    commit((m) => {
      m.projectInfo[id] = { id, name: name.trim() || 'New field', value: value ?? '' };
      return m;
    });
    return id;
  },

  updateProjectInfo: (id, patch) =>
    commit((m) => {
      const e = m.projectInfo[id];
      if (!e) return m;
      if (patch.name !== undefined) e.name = patch.name;
      if (patch.value !== undefined) e.value = patch.value;
      return m;
    }),

  deleteProjectInfo: (id) =>
    commit((m) => {
      delete m.projectInfo[id];
      return m;
    }),
});
