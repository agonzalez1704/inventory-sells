"use client";

import * as React from "react";

// Where drawers and popups mount. Default (null) is <body>; a subtree with its
// own theme (Ruli's dark storefront) mounts them inside itself so they inherit
// its colors and font instead of the app's.
export const PortalContainer = React.createContext<HTMLElement | null>(null);

export function PortalesDentro({ children }: { children: React.ReactNode }) {
  const [el, setEl] = React.useState<HTMLElement | null>(null);
  return (
    <PortalContainer.Provider value={el}>
      {children}
      <div ref={setEl} />
    </PortalContainer.Provider>
  );
}
