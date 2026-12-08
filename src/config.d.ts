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
  windowState: {
    x: number;
    y: number;
    width: number;
    height: number;
    isMaximised: boolean;
  };
};
