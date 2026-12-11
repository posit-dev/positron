# SuspendAll

A request to suspend several sessions

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**session_ids** | **Array&lt;string&gt;** | The sessions to suspend; all running sessions if omitted | [optional] [default to undefined]
**mode** | **string** |  | [default to undefined]
**reason** | [**SuspendReason**](SuspendReason.md) |  | [default to undefined]
**shutdown** | **boolean** | Exit the server afterwards. In best_effort mode, sessions that could not be suspended are shut down and the server exits; in strict mode the server exits only if every session was suspended. A client attaching to a session being suspended for idle, shutdown or host cancels the operation and the exit | [optional] [default to undefined]

## Example

```typescript
import { SuspendAll } from './api';

const instance: SuspendAll = {
    session_ids,
    mode,
    reason,
    shutdown,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
