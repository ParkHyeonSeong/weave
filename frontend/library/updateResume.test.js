// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearUpdateResume, completeUpdateResume, readUpdateResume, reloadSuppressed, saveUpdateResume } from './updateResume';

const scrum = {
  boardId: 4, date: '2026-12-09', day: 2, tab: 'retro', view: 'week',
  retroView: 'person', top: 243, left: 90,
};
afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('restores a single account, target and board, without saving text or credentials', () => {
  expect(saveUpdateResume('old', 'new', 3, { ...scrum, body: 'private' })).toBe(true);
  expect(sessionStorage.getItem('weave:update-resume')).not.toContain('private');
  expect(readUpdateResume('new', 3, 4)?.scrum).toEqual(scrum);
  expect(readUpdateResume('old', 3, 4)).toBeNull();
  expect(readUpdateResume('new', 9, 4)).toBeNull();
  expect(readUpdateResume('new', 3, 7)).toBeNull();
  expect(readUpdateResume('new', 3)).toBeNull();
  clearUpdateResume();
  expect(readUpdateResume('new', 3, 4)).toBeNull();
});

it('suppresses a repeated reload after landing on an old build, and expires stale positions', () => {
  vi.useFakeTimers();
  saveUpdateResume('old', 'new', 3, scrum);
  vi.advanceTimersByTime(61000);
  expect(reloadSuppressed('new', 3)).toBe(true);
  expect(reloadSuppressed('new', 8)).toBe(false);
  vi.advanceTimersByTime(240000);
  expect(readUpdateResume('new', 3, 4)).toBeNull();
  expect(reloadSuppressed('new', 3)).toBe(true);
});

it('preserves the cooldown when the completion notification consumes the marker', () => {
  vi.useFakeTimers();
  saveUpdateResume('a', 'b', 3);
  const mark = readUpdateResume('b', 3);
  expect(mark).toBeTruthy();
  completeUpdateResume(mark);
  expect(reloadSuppressed('b', 3)).toBe(true);
  expect(reloadSuppressed('c', 3)).toBe(true);
  vi.advanceTimersByTime(60001);
  expect(reloadSuppressed('c', 3)).toBe(false);
  // B 전환 성공 후 다른 빌드를 직접 열었고, 서버가 다시 B를 제공하는 경우.
  expect(reloadSuppressed('b', 3)).toBe(false);
});

it('fails safely on unavailable storage or corrupt data', () => {
  sessionStorage.setItem('weave:update-resume', '{');
  expect(readUpdateResume('b', 3)).toBeNull();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('disabled'); });
  expect(saveUpdateResume('a', 'b', 3)).toBe(false);
  expect(readUpdateResume('b', 3)).toBeNull();
});
