"use client";

import * as React from "react";

// Where drawers and popups mount. Default (undefined) is <body>; a subtree with
// its own theme (Ruli's dark storefront) mounts them inside itself so they
// inherit its colors and font instead of the app's. Never default to null:
// Base UI reads a null container as "not mounted yet" and renders nothing, which
// silently kills every combobox and drawer outside that subtree.
export const PortalContainer = React.createContext<HTMLElement | null | undefined>(undefined);

export function PortalesDentro({ children }: { children: React.ReactNode }) {
  const [el, setEl] = React.useState<HTMLElement | null>(null);
  return (
    <PortalContainer.Provider value={el}>
      {children}
      <div ref={setEl} />
    </PortalContainer.Provider>
  );
}
