/** 接口出错时返回的内容。message 是可以直接显示给用户的中文。 */
export interface ApiErrorBody {
  error: ApiErrorCode;
  message: string;
  /** 能去作品的“生成记录”里处理时，写明去哪一块。 */
  place?: RecordsPlace;
}

/** 作品的“生成记录”里的一块：余额不足停下的，或者全部记录。 */
export type RecordsPlace = 'held' | 'records';

export type ApiErrorCode =
  | 'invalid_input'
  | 'bad_origin'
  | 'not_signed_in'
  | 'sign_in_failed'
  | 'too_many_attempts'
  | 'too_many_uploads'
  | 'forbidden'
  | 'not_found'
  | 'username_taken'
  | 'cannot_disable_self'
  | 'version_conflict'
  | 'name_taken'
  | 'has_approved'
  | 'in_use'
  | 'not_empty'
  | 'no_budget'
  | 'over_budget'
  | 'quote_changed'
  | 'not_ready'
  | 'job_moved_on'
  | 'work_archived'
  | 'already_confirmed'
  | 'request_reused'
  | 'unreadable_file'
  | 'disabled'
  | 'key_required'
  | 'secrets_key_missing'
  | 'images_missing'
  | 'too_many_images'
  | 'unsuitable_image'
  | 'unsuitable_recording'
  | 'unsuitable_music'
  | 'unsuitable_video'
  | 'file_too_large'
  | 'storage_full'
  | 'busy'
  | 'request_failed'
  | 'internal';
