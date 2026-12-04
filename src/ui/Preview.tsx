// Rendered note in a WebView. The page loads once; later changes replace
// its content in place (keeping the scroll position) instead of reloading.
import { useEffect, useRef, useState, type ComponentType, type Ref } from 'react';
import { Linking, StyleSheet } from 'react-native';
import { WebView as RNWebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';

import { previewPage, renderBody, type PreviewMessage } from '@/render/render';
import { useTheme } from './theme';

// The package types WebView as WebView<P = undefined>, whose props become
// WebViewProps & undefined (never) with current React types.
type WebViewHandle = { injectJavaScript: (script: string) => void };
const WebView = RNWebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebViewHandle> }>;

type Props = {
  body: string;
  kind: string;
  baseUrl: string; // file:// folder of the note, so ../assets/x.png loads
  exists: (kind: string, id: string) => boolean;
  onMessage: (m: PreviewMessage) => void;
};

export function Preview(props: Props) {
  const t = useTheme();
  // A theme change builds a new page.
  return <PreviewPage key={`${t.dark}:${props.baseUrl}`} {...props} />;
}

function PreviewPage({ body, kind, baseUrl, exists, onMessage }: Props) {
  const t = useTheme();
  const web = useRef<WebViewHandle>(null);
  const html = renderBody(body, kind, exists);
  const latest = useRef(html);
  const loaded = useRef(false);

  // The page is built once; later changes are injected (see the effect).
  const [source] = useState(() => {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    return { html: previewPage(html, t.dark, nonce), baseUrl };
  });

  useEffect(() => {
    latest.current = html;
    if (loaded.current) web.current?.injectJavaScript(`window.__setBody(${JSON.stringify(html)}); true;`);
  }, [html]);

  const handle = (e: WebViewMessageEvent) => {
    let m: PreviewMessage;
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.type === 'url') {
      void Linking.openURL(m.href);
      return;
    }
    onMessage(m);
  };

  return (
    <WebView
      ref={web}
      source={source}
      originWhitelist={['*']}
      onMessage={handle}
      onLoadEnd={() => {
        loaded.current = true;
        // Catch up with edits made while the page was loading.
        web.current?.injectJavaScript(`window.__setBody(${JSON.stringify(latest.current)}); true;`);
      }}
      allowFileAccess
      allowFileAccessFromFileURLs
      setSupportMultipleWindows={false}
      style={[styles.web, { backgroundColor: t.bg }]}
    />
  );
}

const styles = StyleSheet.create({ web: { flex: 1 } });
