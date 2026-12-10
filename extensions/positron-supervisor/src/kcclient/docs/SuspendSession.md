# SuspendSession

A request to suspend a session

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**reason** | [**SuspendReason**](SuspendReason.md) |  | [default to undefined]
**dry_run** | **boolean** | Only check for blockers and estimate the size | [optional] [default to undefined]
**allow_child_processes** | **boolean** | Suspend even if the kernel has child processes | [optional] [default to undefined]
**unserializable** | [**UnserializableAction**](UnserializableAction.md) |  | [optional] [default to undefined]

## Example

```typescript
import { SuspendSession } from './api';

const instance: SuspendSession = {
    reason,
    dry_run,
    allow_child_processes,
    unserializable,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
