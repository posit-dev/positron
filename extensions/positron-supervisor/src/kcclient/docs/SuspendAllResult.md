# SuspendAllResult


## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**results** | [**Array&lt;SessionSuspendResult&gt;**](SessionSuspendResult.md) |  | [default to undefined]
**cancelled** | **boolean** | A client attached during the operation, which cancelled the remaining suspends (and the exit) | [optional] [default to undefined]
**exiting** | **boolean** | The server is exiting | [optional] [default to undefined]

## Example

```typescript
import { SuspendAllResult } from './api';

const instance: SuspendAllResult = {
    results,
    cancelled,
    exiting,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
