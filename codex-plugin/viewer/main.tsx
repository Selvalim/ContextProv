import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider } from "antd";
import App from "./App";
import "./styles.css";

import { parseSession } from "./session";

const root = document.getElementById("root")!;
async function openSession() {
  const block = document.getElementById("session")!;
  const data = await fetchData(block.textContent!.trim());
  block.remove();
  const session = parseSession(data);
  ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: "#167A86",
          colorInfo: "#167A86",
          colorSuccess: "#4E8B62",
          colorWarning: "#D88924",
          colorError: "#C94E4E",
          colorText: "#152536",
          colorTextSecondary: "#607183",
          colorBorder: "#D5DEE7",
          borderRadius: 8,
          fontFamily:
            '"Inter", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        },
        components: {
          Card: { headerBg: "#FFFFFF" },
          Segmented: { itemSelectedBg: "#FFFFFF" },
          Slider: {
            railBg: "#DCE5EC",
            railHoverBg: "#DCE5EC",
            railSize: 3,
            handleSize: 7,
            handleSizeHover: 9,
            handleLineWidth: 1.5,
            handleLineWidthHover: 2,
          },
        },
      }}
    >
      <App {...session} />
    </ConfigProvider>
  </React.StrictMode>,
);

}

async function fetchData(encoded: string) {
  const chunks: BlobPart[] = [];
  for (let i = 0; i < encoded.length; i += 65536) {
    const part = atob(encoded.slice(i, i + 65536));
    chunks.push(Uint8Array.from(part, c => c.charCodeAt(0)));
  }
  const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).json();
}
openSession().catch(error => {
  root.textContent = "Could not open this report. " + String(error).slice(0, 300);
});
