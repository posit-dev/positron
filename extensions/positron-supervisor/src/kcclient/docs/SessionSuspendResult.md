# SessionSuspendResult


## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**session_id** | **string** |  | [default to undefined]
**status** | **string** |  | [default to undefined]
**blockers** | [**Array&lt;Blocker&gt;**](Blocker.md) |  | [optional] [default to undefined]
**error** | **string** |  | [optional] [default to undefined]

## Example

```typescript
import { SessionSuspendResult } from './api';

const instance: SessionSuspendResult = {
    session_id,
    status,
    blockers,
    error,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
