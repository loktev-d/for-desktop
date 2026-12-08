declare type DesktopConfig = {
  firstLaunch: boolean;
  customFrame: boolean;
  minimiseToTray: boolean;
  startMinimisedToTray: boolean;
  spellchecker: boolean;
  hardwareAcceleration: boolean;
  discordRpc: boolean;
  /** zz: show what I play (Rich Presence and the process list) */
  activity: boolean;
  /** zz: send Rich Presence lines and images, not only the game */
  activityDetails: boolean;
  /** zz: game names never shown */
  activityHidden: string[];
  /** zz: in-game overlay while in a call */
  overlay: boolean;
  /** zz: the overlay in any call, not only while a game runs */
  overlayWithoutGame: boolean;
  /** zz: the overlay lists only who is talking */
  overlaySpeakingOnly: boolean;
  /** zz: where the overlay was moved to (screen coordinates) */
  overlayPosition: { x: number; y: number } | null;
  windowState: {
    x: number;
    y: number;
    width: number;
    height: number;
    isMaximised: boolean;
  };
};
