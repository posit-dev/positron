# ServerConfiguration


## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**idle_shutdown_hours** | **number** | The number of hours the server will wait before shutting down idle sessions (-1 if idle shutdown is disabled) | [optional] [default to undefined]
**resource_sample_interval_ms** | **number** | The interval in milliseconds at which resource usage is sampled. A value of 0 disables resource usage sampling. | [optional] [default to undefined]
**resource_include_children** | **boolean** | Whether the resource usage reported for a session includes the usage of its child processes. When false, only the session\&#39;s own process is measured. | [optional] [default to undefined]
**log_level** | **string** | The current log level | [optional] [default to undefined]
**shutdown_action** | [**ShutdownAction**](ShutdownAction.md) |  | [optional] [default to undefined]
**suspend_max_bytes** | **number** | The most bytes the suspend store may hold; 0 means no limit | [optional] [default to undefined]
**suspend_dir** | **string** | The directory that holds suspended sessions. Changing it is refused while a session is being suspended or resumed | [optional] [default to undefined]
**suspend_expire_days** | **number** | Days after which suspended sessions are deleted; 0 means never | [optional] [default to undefined]
**suspend_unserializable** | [**UnserializableAction**](UnserializableAction.md) |  | [optional] [default to undefined]
**no_client_grace_seconds** | **number** | With suspend enabled (--suspend-dir): how long the server waits, once no client process is alive and no session is connected, before shutting down as if idle (with its shutdown_action). While idle_suspend_seconds is set, the server also waits until no session is running. 0 means never | [optional] [default to undefined]
**idle_suspend_seconds** | **number** | With suspend enabled (--suspend-dir): how long a session must be both idle and disconnected before it is suspended. The server keeps running. 0 means never | [optional] [default to undefined]
**idle_suspend_blocked** | [**BlockedAction**](BlockedAction.md) |  | [optional] [default to undefined]

## Example

```typescript
import { ServerConfiguration } from './api';

const instance: ServerConfiguration = {
    idle_shutdown_hours,
    resource_sample_interval_ms,
    resource_include_children,
    log_level,
    shutdown_action,
    suspend_max_bytes,
    suspend_dir,
    suspend_expire_days,
    suspend_unserializable,
    no_client_grace_seconds,
    idle_suspend_seconds,
    idle_suspend_blocked,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
