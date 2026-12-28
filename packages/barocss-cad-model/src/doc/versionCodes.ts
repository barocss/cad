// Pure document-level version/branch/merge refusal codes (zero upward dependencies).
export type VersionCode =
  | 'VERSION_INPUT' | 'VERSION_UNKNOWN' | 'VERSION_NAME' | 'VERSION_NO_CHANGE' | 'VERSION_KEY_COLLISION' | 'VERSION_LOG' | 'VERSION_NOT_LOADED'
  | 'BRANCH_UNKNOWN' | 'BRANCH_NAME' | 'BRANCH_EXISTS' | 'BRANCH_UNSAVED'
  | 'MERGE_SAME' | 'MERGE_UP_TO_DATE' | 'MERGE_NO_BASE' | 'MERGE_ORDER'
  // merge conflicts (returned as data, not thrown)
  | 'FEATURE_EDITED_BOTH' | 'FEATURE_DELETED_EDITED' | 'MERGE_DANGLING' | 'PARAMETER_BOTH' | 'ITEM_EDITED_BOTH' | 'ITEM_DELETED_EDITED'
  | 'ID_CLASH' | 'FIELD_BOTH';
