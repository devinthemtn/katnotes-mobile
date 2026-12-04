import { useColorScheme } from 'react-native';
import { DARK, LIGHT, type Palette } from '../render/render.ts';

export type Theme = Palette & { dark: boolean };

export function useTheme(): Theme {
  const dark = useColorScheme() === 'dark';
  return { ...(dark ? DARK : LIGHT), dark };
}
