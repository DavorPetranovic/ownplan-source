// @vitest-environment jsdom
/**
 * Profiles window (v82): the seeded list, New, a refused dimension edit, the
 * protected default, catalogue import; and the helpers it draws with.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { DEFAULT_SECTION_PROFILE_ID, sectionDimsProblem, sectionProfileRings, type SectionProfile } from '@core/index';
import { SectionProfilesWindow, dimsForShape, profileUsage } from '@ui/panels/SectionProfilesWindow';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const profiles = (): SectionProfile[] => Object.values(s().model.sectionProfiles ?? {});

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const open = () => render(<SectionProfilesWindow onClose={() => {}} />);
const rows = () => [...document.querySelectorAll('.lines-list [data-profile]')];
const rowOf = (id: string) => document.querySelector(`.lines-list [data-profile="${id}"]`) as HTMLElement;

describe('Profiles window', () => {
  it('lists the seeded profiles with their sizes, the default first and selected', () => {
    open();
    expect(rows().map((r) => r.getAttribute('data-profile'))).toEqual(profiles().map((p) => p.id));
    expect(rows().length).toBeGreaterThanOrEqual(3);
    expect(rowOf(DEFAULT_SECTION_PROFILE_ID)).toHaveClass('active');
    expect(rowOf('sp-200ub25').textContent).toContain('200UB25.4');
    // The thumbnail is drawn from the profile's rings.
    expect(rowOf('sp-200ub25').querySelector('svg path')).not.toBeNull();
    // Usage is in the tooltip.
    expect(rowOf('sp-200ub25').getAttribute('title')).toContain('no beam or column');
  });

  it('search narrows the list', () => {
    open();
    fireEvent.change(screen.getByLabelText('Search profiles'), { target: { value: 'shs' } });
    expect(rows().map((r) => r.getAttribute('data-profile'))).toEqual(['sp-89shs5']);
  });

  it('New adds a profile and selects it', () => {
    open();
    const before = profiles().length;
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    expect(profiles()).toHaveLength(before + 1);
    const added = profiles().find((p) => p.name.startsWith('Profile'))!;
    expect(rowOf(added.id)).toHaveClass('active');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(added.name);
  });

  it('a refused dimension edit keeps the value and says why', () => {
    open();
    fireEvent.click(rowOf('sp-200ub25'));
    const flange = screen.getByLabelText('Flange') as HTMLInputElement;
    expect(flange.value).toBe('7.8');
    // Two flanges of 150 are thicker than a 203 deep section.
    fireEvent.change(flange, { target: { value: '150' } });
    fireEvent.blur(flange);
    expect(s().model.sectionProfiles['sp-200ub25'].dims?.tf).toBe(7.8);
    expect((screen.getByLabelText('Flange') as HTMLInputElement).value).toBe('7.8');
    expect(screen.getByRole('alert').textContent).toBe('The flanges are thicker than the depth.');
    // A good edit is written and clears the message.
    const depth = screen.getByLabelText('Depth') as HTMLInputElement;
    fireEvent.change(depth, { target: { value: '250' } });
    fireEvent.blur(depth);
    expect(s().model.sectionProfiles['sp-200ub25'].dims?.d).toBe(250);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Delete is disabled for the default and works for another', () => {
    open();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    fireEvent.click(rowOf('sp-89shs5'));
    const del = screen.getByRole('button', { name: 'Delete' });
    expect(del).toBeEnabled();
    fireEvent.click(del);
    expect(s().model.sectionProfiles['sp-89shs5']).toBeUndefined();
  });

  it('catalogue import adds 200UB25.4 once (the seed already has it) and a new size once', () => {
    open();
    const before = profiles().length;
    fireEvent.click(screen.getByRole('button', { name: 'From catalogue…' }));
    const dialog = screen.getByRole('dialog', { name: 'Catalogue' });
    fireEvent.change(within(dialog).getByLabelText('Search catalogue'), { target: { value: '200UB25.4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /200UB25\.4/ }));
    expect(profiles()).toHaveLength(before);
    expect(profiles().filter((p) => p.catalogueKey === 'au:200UB25.4')).toHaveLength(1);
    expect(rowOf('sp-200ub25')).toHaveClass('active');

    // A size the project lacks is added, and asking again adds nothing.
    const pick = (q: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'From catalogue…' }));
      const d = screen.getByRole('dialog', { name: 'Catalogue' });
      fireEvent.change(within(d).getByLabelText('Search catalogue'), { target: { value: q } });
      fireEvent.click(within(d).getByRole('button', { name: new RegExp(q.replace('.', '\\.')) }));
    };
    pick('310UB40.4');
    pick('310UB40.4');
    expect(profiles()).toHaveLength(before + 1);
    expect(profiles().filter((p) => p.catalogueKey === 'au:310UB40.4')).toHaveLength(1);
  });

  it('From selection is disabled with a reason when nothing closed is selected', () => {
    open();
    const btn = screen.getByRole('button', { name: 'From selection' });
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('title')).toMatch(/Select a closed region/);
  });

  it('follows sectionProfilesFocus while open', () => {
    open();
    act(() => s().openSectionProfiles('sp-89shs5'));
    expect(rowOf('sp-89shs5')).toHaveClass('active');
  });

  it('a shape change keeps a drawable profile', () => {
    open();
    fireEvent.change(screen.getByLabelText('Shape'), { target: { value: 'ishape' } });
    const p = s().model.sectionProfiles[DEFAULT_SECTION_PROFILE_ID];
    expect(p.shape).toBe('ishape');
    expect(sectionProfileRings(p)).not.toBeNull();
    expect(screen.getByLabelText('Web')).toBeInTheDocument();
  });
});

describe('helpers', () => {
  it('dimsForShape fills what the new shape needs', () => {
    for (const shape of ['rectangle', 'circle', 'ishape', 'channel', 'angle', 'tee', 'rhs', 'chs'] as const) {
      expect(sectionDimsProblem(shape, dimsForShape(shape, { d: 90, b: 45 })), shape).toBeNull();
      expect(sectionDimsProblem(shape, dimsForShape(shape, undefined)), shape).toBeNull();
    }
  });

  it('profileUsage counts members, a dangling id under the default', () => {
    const m = {
      sectionProfiles: s().model.sectionProfiles,
      structuralMembers: {
        a: { sectionProfileId: 'sp-200ub25' },
        b: { sectionProfileId: 'gone' },
        c: {},
      },
    } as unknown as Parameters<typeof profileUsage>[0];
    expect(profileUsage(m)).toEqual({ 'sp-200ub25': 1, [DEFAULT_SECTION_PROFILE_ID]: 2 });
  });
});
