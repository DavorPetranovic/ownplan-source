/** General object types (v90, decision D4): plan symbols and wall hosting. */
export {
  planSymbolPaths,
  groupPlanSymbolPaths,
  localPlanSymbolPaths,
  placePlanSymbolPaths,
  drawsPlanSymbol,
  isPlanSymbolItem,
  sanitizePlanSymbol,
  planSymbolBounds,
  type SymbolStroke,
  type SymbolFill,
  type SymbolPaths,
} from './planSymbol';
export { wallHostTransform, nearestWallHost, followWallHosts, settleWallHosts, rehostGroup, WALL_HOST_REACH } from './wallHost';
