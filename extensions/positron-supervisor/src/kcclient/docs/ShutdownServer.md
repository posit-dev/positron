# ShutdownServer

A request to shut down the server

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**suspend** | **boolean** | Suspend running sessions before exiting (best effort, reason &#x60;shutdown&#x60;), once busy ones are idle; false stops them. The server\&#39;s shutdown_action if omitted | [optional] [default to undefined]

## Example

```typescript
import { ShutdownServer } from './api';

const instance: ShutdownServer = {
    suspend,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
