import "@fontsource-variable/overpass/wght.css";
import "@fontsource/anton/400.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

const root = document.querySelector("#root");
if (!root) throw new Error("Missing app root");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
