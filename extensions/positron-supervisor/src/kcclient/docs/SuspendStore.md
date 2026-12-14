# SuspendStore

The suspend store

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**path** | **string** |  | [default to undefined]
**used_bytes** | **number** |  | [default to undefined]
**max_bytes** | **number** | The most bytes the store may hold; 0 means no limit | [default to undefined]
**free_disk_bytes** | **number** | The bytes the store can still write: the lesser of the free space on its disk and what is left of the user\&#39;s disk quota. Absent when it cannot be determined | [optional] [default to undefined]
**free_disk_source** | **string** | The device or file system that holds the store | [optional] [default to undefined]
**free_disk_quota** | **boolean** | Whether free_disk_bytes is what is left of the user\&#39;s disk quota, rather than the free space on the disk | [optional] [default to undefined]
**session_count** | **number** |  | [default to undefined]

## Example

```typescript
import { SuspendStore } from './api';

const instance: SuspendStore = {
    path,
    used_bytes,
    max_bytes,
    free_disk_bytes,
    free_disk_source,
    free_disk_quota,
    session_count,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
