import { useContext } from "react";

import { ChoreographyContext } from "./ChoreographyContext";

export function useChoreography() {
  const ctx = useContext(ChoreographyContext);
  if (!ctx) {
    throw new Error(
      "useChoreography() must be used inside a <ChoreographyProvider>",
    );
  }
  return ctx;
}
