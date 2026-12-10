# SuspendInfo

Information about a suspended or suspending session

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**reason** | [**SuspendReason**](SuspendReason.md) |  | [default to undefined]
**suspended_at** | **string** |  | [optional] [default to undefined]
**last_used** | **string** |  | [optional] [default to undefined]
**disk_bytes** | **number** |  | [optional] [default to undefined]
**memory_bytes_at_suspend** | **number** |  | [optional] [default to undefined]
**object_count** | **number** |  | [optional] [default to undefined]
**skipped** | [**Array&lt;SkippedObject&gt;**](SkippedObject.md) |  | [optional] [default to undefined]
**resume_attempts** | **number** |  | [optional] [default to undefined]
**last_error** | **string** |  | [optional] [default to undefined]
**progress** | **object** | The kernel\&#39;s last suspend_progress message, while suspending | [optional] [default to undefined]
**state** | **string** | The state recorded in the suspend store. A session another supervisor is suspending or resuming is listed with its recorded state and cannot be resumed or changed from here. | [optional] [default to undefined]

## Example

```typescript
import { SuspendInfo } from './api';

const instance: SuspendInfo = {
    reason,
    suspended_at,
    last_used,
    disk_bytes,
    memory_bytes_at_suspend,
    object_count,
    skipped,
    resume_attempts,
    last_error,
    progress,
    state,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
