import { createContext, useContext, useMemo } from 'react';
import { usePageState } from '@/hooks/usePageState';

/** Every section and folding part of the Settings page, and whether it starts open. */
const START_OPEN = {
  general: true,
  delivery: false,
  reviews: false,
  automation: true,
  ai: false,
  blog: false,
  'blog.keys': false,
  'blog.options': false,
  'facebook.page': false,
  'facebook.posts': false,
} as const;

type SettingsSections = {
  isOpen: (id: string) => boolean;
  toggle: (id: string) => void;
};

export const SettingsSectionsContext = createContext<SettingsSections>({
  isOpen: () => true,
  toggle: () => {},
});

export const useSettingsSections = () => useContext(SettingsSectionsContext);

/** Which sections are open, remembered in this browser. */
export function useSettingsSectionsState() {
  const [open, setOpen] = usePageState<Record<string, boolean>>('settingsSections', {});
  return useMemo(() => {
    const isOpen = (id: string) => open[id] ?? START_OPEN[id as keyof typeof START_OPEN] ?? true;
    const setAll = (value: boolean) =>
      setOpen(Object.fromEntries(Object.keys(START_OPEN).map((id) => [id, value])));
    return {
      isOpen,
      toggle: (id: string) => setOpen((prev) => ({ ...prev, [id]: !isOpen(id) })),
      expandAll: () => setAll(true),
      collapseAll: () => setAll(false),
    };
  }, [open, setOpen]);
}
