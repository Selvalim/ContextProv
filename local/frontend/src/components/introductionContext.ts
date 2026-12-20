import { createContext, useContext } from "react";

// Keep the context outside the drawer hot-reload boundary so consumers share its identity.
export const IntroductionContext = createContext({ openTask: () => {}, openOperation: (_id: string) => {},
  showOperationMenu: (_id: string, _point: { clientX: number; clientY: number }) => {},
  close: () => {}, isOpen: false, menuOpen: false });
export const useIntroduction = () => useContext(IntroductionContext);
