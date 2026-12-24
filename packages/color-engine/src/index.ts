export { canonicalHash, canonicalJson, paletteIdentity, seededRandom } from './reproducibility.ts';
export { generateCandidates, mapToGamut } from './generation.ts';
export { contrastRatio, contrastUsage, enhancedText, formatRatio, opaque, previewPairs, validateTokens } from './contrast.ts';
export { buildPalette, distance, engineVersion, explore, exploreRequest, importPalette, restorePalette } from './exploration.ts';
export { exploreThemes, exploreThemeRequest, importThemePair, updateThemePair } from './theme-pairing.ts';
export type { ThemeResult } from './theme-pairing.ts';
export { rejectedFingerprints } from './history.ts';
export { colorVisionModes, simulateHex, simulateVision, visionModes } from './color-vision.ts';
export type { VisionHint, VisionMode } from './color-vision.ts';
export { closestAnchor } from './anchors.ts';
export { findProjectOutcome, hasProfileAdminRoles, inspectProjectPalette, projectReport } from './project-integration.ts';
export { adminRolesFor } from './admin-roles.ts';
export { summarizeCandidates } from './candidate-summary.ts';
export type { CandidateSummary, SummaryLanguage } from './candidate-summary.ts';
export { componentChecks } from './component-checks.ts';
export type { ComponentCheck } from './component-checks.ts';
export { checkDesignColors } from './design-colors.ts';
export type { DesignColorCheck, DesignPairGap, DesignPairResult } from './design-colors.ts';
export { compareStyleMatches, matchStyle, styleFeatureValues, styleProfileFromColors } from './style-profile.ts';
export type { StyleMatch, StyleSkipReason } from './style-profile.ts';
export { compareStyleToPalette, orderStyleMatches, styleTraits } from './style-ranking.ts';
export type { StyleTraits } from './style-ranking.ts';
export {
  counterpartInputHash, counterpartMatch, counterpartWeights, diagnoseCounterpartRequest, findCounterpartEvidence, preflightCounterpart, recommendCounterpartRequest, recommendCounterparts, selectCounterparts,
  verifyCounterpartSource,
} from './counterpart.ts';
export type { CounterpartMatch, CounterpartOutcome } from './counterpart.ts';
export { acceptAccentSuggestion, suggestAccents } from './accent-suggestions.ts';
export type { AccentSuggestionOutcome } from './accent-suggestions.ts';
export { acceptRefinement, refinePalette } from './refinement.ts';
export type { RefinementOutcome } from './refinement.ts';
export { compareThemes } from './role-comparison.ts';
export type { ComparedSide, RoleDifference, SideComparison } from './role-comparison.ts';
export { auditProjectCss, hashSource, inventoryProjectCss } from './project-audit.ts';
export type { ProjectCssInventory } from './project-audit.ts';
