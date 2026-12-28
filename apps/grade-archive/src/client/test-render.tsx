import { ToastProvider } from "./components/ui";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { LearningProvider } from "./hooks/useLearningStatus";

export function renderWithToast(element: ReactElement) {
  return render(element, { wrapper: ToastProvider });
}

export function renderLearning(element: ReactElement) {
  return renderWithToast(<LearningProvider>{element}</LearningProvider>);
}
