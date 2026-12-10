# Blocker

Something that prevents a session from being suspended

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**kind** | **string** | unsupported, busy, prompt, child_processes, unserializable, cache_full, disk_full or other | [default to undefined]
**message** | **string** | A description of the blocker, readable by an end user | [default to undefined]
**objects** | **Array&lt;string&gt;** | The names of the objects involved, if any | [optional] [default to undefined]

## Example

```typescript
import { Blocker } from './api';

const instance: Blocker = {
    kind,
    message,
    objects,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
