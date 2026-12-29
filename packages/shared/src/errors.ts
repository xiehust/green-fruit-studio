/** 接口出错时返回的内容。message 是可以直接显示给用户的中文。 */
export interface ApiErrorBody {
  error: ApiErrorCode;
  message: string;
}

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
  | 'file_too_large'
  | 'storage_full'
  | 'busy'
  | 'request_failed'
  | 'internal';
