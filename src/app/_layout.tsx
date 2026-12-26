import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useColorScheme } from 'react-native';
import { VaultProvider } from '@/ui/VaultContext';

export default function RootLayout() {
  const dark = useColorScheme() === 'dark';
  return (
    <ThemeProvider value={dark ? DarkTheme : DefaultTheme}>
      <VaultProvider>
        <StatusBar style="auto" />
        <Stack>
          <Stack.Screen name="index" options={{ title: 'KatNotes' }} />
          <Stack.Screen name="note/[kind]/[id]" options={{ title: '' }} />
          <Stack.Screen name="settings" options={{ title: 'Settings' }} />
          <Stack.Screen name="cloud-folder" options={{ title: 'Choose folder' }} />
          <Stack.Screen name="sync" options={{ title: 'Sync' }} />
        </Stack>
      </VaultProvider>
    </ThemeProvider>
  );
}
