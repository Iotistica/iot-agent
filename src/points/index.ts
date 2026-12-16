export { createPointNameNormalizationInterceptor } from './interceptor.js';
export { getPointNameCatalog, resetPointNameCatalogForTests } from './catalog.js';
export type { CatalogMetrics, PointNameCatalog } from './catalog.js';
export { normalizePointName, buildNameFromTemplate } from './normalize-name.js';
export { computeProvisionalPointId, computeShortHash, naturalKey } from './identity.js';
export { CURRENT_POINT_NAME_RULES_VERSION, POINT_NAMING_PRESETS, DEFAULT_POINT_NAMING_CONFIG } from './types.js';
export type { PointIdentity, PointNameProvenance, Logger, PointNamingConfig, PointNamingPreset } from './types.js';
