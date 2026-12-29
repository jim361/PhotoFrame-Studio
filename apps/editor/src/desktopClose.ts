type CloseOptions = {
  state: () => { ready: boolean; busy: boolean; safeToSave: boolean };
  setClosing: (closing: boolean) => void;
  flush: () => Promise<void>;
  prepareClose: () => Promise<void>;
  resume: () => Promise<void>;
  confirmDiscard: () => Promise<boolean>;
  deferred: () => void;
  failed: (error: unknown) => void;
};

export function createDesktopCloseHandler(options: CloseOptions) {
  let running = false;
  return async (destroy: () => Promise<void>) => {
    if (running) return;
    const state = options.state();
    if (!state.ready || state.busy) { options.deferred(); return; }
    running = true;
    options.setClosing(true);
    let preparing = false, destroyed = false;
    try {
      let saved = false;
      if (state.safeToSave) {
        try { await options.flush(); saved = true; }
        catch (error) { options.failed(error); }
      }
      if (saved || await options.confirmDiscard()) {
        preparing = true;
        await options.prepareClose();
        await destroy(); destroyed = true;
      }
    } catch (error) { options.failed(error); }
    finally {
      if (preparing && !destroyed) {
        try { await options.resume(); } catch (error) { options.failed(error); }
      }
      running = false; options.setClosing(false);
    }
  };
}
