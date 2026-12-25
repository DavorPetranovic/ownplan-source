/**
 * Command system barrel. Importing this module registers every app command as a
 * side effect (PU-T1), so any surface that imports from `@ui/commands` sees a
 * populated registry.
 */
import './appCommands'; // side-effect: register all app commands

export * from './registry';
export { CommandButton } from './CommandButton';
