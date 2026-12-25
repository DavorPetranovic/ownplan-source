/**
 * A counter that bumps when the async CSG engine becomes ready. The model
 * alone does not change when the WASM load completes, so a 2D drawing that
 * shows Solid Element Operation cuts (plan cut, section, sheet) adds this to
 * its memo deps to re-derive from the cut bodies instead of keeping the plain
 * bodies it drew while the engine was pending. Same pattern as
 * BooleanSolids3D / Terrain3D, minus their extra rebuild on mount: the
 * subscription fires at once when the engine is already ready, and that call
 * is skipped only when the render before it already saw the engine. The
 * engine can land between that render and the effect; the call then bumps.
 */
import { useEffect, useRef, useState } from 'react';
import { onBooleanEngineReady, isBooleanEngineReady } from '@core/index';

export const useBooleanEngineTick = (): number => {
  const [tick, setTick] = useState(0);
  // Readiness as the latest render saw it (what the caller's memo derived from).
  const readyAtRender = useRef(false);
  readyAtRender.current = isBooleanEngineReady();
  useEffect(() => {
    let skip = readyAtRender.current;
    return onBooleanEngineReady(() => {
      if (skip) {
        skip = false;
        return;
      }
      setTick((t) => t + 1);
    });
  }, []);
  return tick;
};
