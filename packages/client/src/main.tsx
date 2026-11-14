import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { AppProvider } from "./state";
import { AssistantProvider } from "./assistantSession";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <AssistantProvider>
          <App />
        </AssistantProvider>
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
