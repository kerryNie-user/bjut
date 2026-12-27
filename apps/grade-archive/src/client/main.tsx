import "./styles.css";
import "./surface.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("缺少应用挂载节点 #root");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
