import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { ToastProvider } from "./components/ToastProvider";
import { LearningProvider } from "./hooks/useLearningStatus";

export function renderWithToast(element: ReactElement) {
  return render(element, { wrapper: ToastProvider });
}

export function renderLearning(element: ReactElement) {
  return renderWithToast(<LearningProvider>{element}</LearningProvider>);
}
