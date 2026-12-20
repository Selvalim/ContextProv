import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider } from "antd";
import App from "./App";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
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
      <App />
    </ConfigProvider>
  </React.StrictMode>,
);
