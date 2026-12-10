# RestoreProgress

Progress of a restore after a resume

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**state** | **string** |  | [default to undefined]
**pause_reason** | **string** |  | [optional] [default to undefined]
**total_bytes** | **number** |  | [default to undefined]
**loaded_bytes** | **number** |  | [default to undefined]
**total_objects** | **number** |  | [default to undefined]
**loaded_objects** | **number** |  | [default to undefined]
**failed_objects** | **number** |  | [default to undefined]
**current** | **object** | The object being loaded: name and bytes | [optional] [default to undefined]

## Example

```typescript
import { RestoreProgress } from './api';

const instance: RestoreProgress = {
    state,
    pause_reason,
    total_bytes,
    loaded_bytes,
    total_objects,
    loaded_objects,
    failed_objects,
    current,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
