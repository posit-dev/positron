# DefaultApi

All URIs are relative to *http://localhost*

|Method | HTTP request | Description|
|------------- | ------------- | -------------|
|[**adoptSession**](#adoptsession) | **PUT** /sessions/{session_id}/adopt | Adopt an existing session|
|[**cancelSuspend**](#cancelsuspend) | **POST** /sessions/{session_id}/suspend/cancel | Cancel a suspend in progress|
|[**channelsUpgrade**](#channelsupgrade) | **GET** /sessions/{session_id}/channels | Upgrade to a WebSocket or domain socket for channel communication|
|[**clientHeartbeat**](#clientheartbeat) | **POST** /client_heartbeat | Notify the server that a client is connected|
|[**connectionInfo**](#connectioninfo) | **GET** /sessions/{session_id}/connection_info | Get Jupyter connection information for the session|
|[**deleteSession**](#deletesession) | **DELETE** /sessions/{session_id} | Delete session|
|[**deregisterMcpWorkspace**](#deregistermcpworkspace) | **DELETE** /mcp/workspaces/{workspace_id} | Deregister a Positron workspace|
|[**executeCode**](#executecode) | **POST** /sessions/{session_id}/execute | Execute code and return results|
|[**getServerConfiguration**](#getserverconfiguration) | **GET** /server_configuration | Get the server configuration|
|[**getSession**](#getsession) | **GET** /sessions/{session_id} | Get session details|
|[**getSessionHistory**](#getsessionhistory) | **GET** /sessions/{session_id}/history | Get the session\&#39;s execution history|
|[**getSuspendStore**](#getsuspendstore) | **GET** /suspend_store | Get the state of the suspend store|
|[**getSuspendedVariables**](#getsuspendedvariables) | **GET** /sessions/{session_id}/suspended_variables | Get the variables a suspended session saved|
|[**interruptSession**](#interruptsession) | **POST** /sessions/{session_id}/interrupt | Interrupt session|
|[**killSession**](#killsession) | **POST** /sessions/{session_id}/kill | Force quit session|
|[**listSessions**](#listsessions) | **GET** /sessions | List active sessions|
|[**mcpWorkspaceChannel**](#mcpworkspacechannel) | **GET** /mcp/workspaces/{workspace_id}/channel | Upgrade to a WebSocket carrying the MCP frontend channel|
|[**newSession**](#newsession) | **PUT** /sessions | Create a new session|
|[**reassignSession**](#reassignsession) | **POST** /sessions/{session_id}/reassign | Give a suspended session to another workspace|
|[**registerMcpWorkspace**](#registermcpworkspace) | **POST** /mcp/workspaces | Register a Positron workspace with the MCP server|
|[**restartSession**](#restartsession) | **POST** /sessions/{session_id}/restart | Restart a session|
|[**restoreSession**](#restoresession) | **POST** /sessions/{session_id}/restore | Control the restore of a resumed session|
|[**resumeSession**](#resumesession) | **POST** /sessions/{session_id}/resume | Resume a suspended session|
|[**serverStatus**](#serverstatus) | **GET** /status | Get server status and information|
|[**setServerConfiguration**](#setserverconfiguration) | **POST** /server_configuration | Change the server configuration|
|[**shutdownServer**](#shutdownserver) | **POST** /shutdown | Shut down all sessions and the server itself|
|[**startSession**](#startsession) | **POST** /sessions/{session_id}/start | Start a session|
|[**suspendAll**](#suspendall) | **POST** /suspend | Suspend several sessions|
|[**suspendSession**](#suspendsession) | **POST** /sessions/{session_id}/suspend | Suspend a session|
|[**updateClientMetadata**](#updateclientmetadata) | **PUT** /sessions/{session_id}/client_metadata | Replace a session\&#39;s client metadata|

# **adoptSession**
> any adoptSession(connectionInfo)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    ConnectionInfo
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let connectionInfo: ConnectionInfo; //

const { status, data } = await apiInstance.adoptSession(
    sessionId,
    connectionInfo
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **connectionInfo** | **ConnectionInfo**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Adopted |  -  |
|**500** | Adoption failed |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **cancelSuspend**
> any cancelSuspend()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.cancelSuspend(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Cancel requested |  -  |
|**400** | Invalid request |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **channelsUpgrade**
> string channelsUpgrade()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.channelsUpgrade(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**string**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Upgraded connection |  -  |
|**400** | Invalid request |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **clientHeartbeat**
> any clientHeartbeat(clientHeartbeat)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    ClientHeartbeat
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let clientHeartbeat: ClientHeartbeat; //

const { status, data } = await apiInstance.clientHeartbeat(
    clientHeartbeat
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **clientHeartbeat** | **ClientHeartbeat**|  | |


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Heartbeat received |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **connectionInfo**
> ConnectionInfo connectionInfo()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.connectionInfo(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**ConnectionInfo**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Connection Info |  -  |
|**500** | Failed |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **deleteSession**
> any deleteSession()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.deleteSession(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Session deleted |  -  |
|**400** | Failed to delete session |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **deregisterMcpWorkspace**
> deregisterMcpWorkspace()

Removes the workspace and invalidates its token. When the last workspace is removed the MCP listener stops and its port is released.

### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let workspaceId: string; // (default to undefined)

const { status, data } = await apiInstance.deregisterMcpWorkspace(
    workspaceId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **workspaceId** | [**string**] |  | defaults to undefined|


### Return type

void (empty response body)

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Workspace deregistered |  -  |
|**401** | Unauthorized |  -  |
|**404** | Workspace not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **executeCode**
> ExecuteReply executeCode(executeRequest)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    ExecuteRequest
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let executeRequest: ExecuteRequest; //

const { status, data } = await apiInstance.executeCode(
    sessionId,
    executeRequest
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **executeRequest** | **ExecuteRequest**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**ExecuteReply**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Execution completed |  -  |
|**400** | Invalid request |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |
|**408** | Execution timed out |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **getServerConfiguration**
> ServerConfiguration getServerConfiguration()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

const { status, data } = await apiInstance.getServerConfiguration();
```

### Parameters
This endpoint does not have any parameters.


### Return type

**ServerConfiguration**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | The current server configuration |  -  |
|**400** | Failed to get configuration |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **getSession**
> ActiveSession getSession()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.getSession(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**ActiveSession**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Session details |  -  |
|**400** | Failed to get session |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **getSessionHistory**
> Array<ExecutionHistoryEntry> getSessionHistory()

Returns the executions the session has run, oldest first. Only the most recent 100 are kept.

### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.getSessionHistory(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**Array<ExecutionHistoryEntry>**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Execution history |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **getSuspendStore**
> SuspendStore getSuspendStore()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

const { status, data } = await apiInstance.getSuspendStore();
```

### Parameters
This endpoint does not have any parameters.


### Return type

**SuspendStore**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | The suspend store |  -  |
|**400** | Suspend is not enabled |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **getSuspendedVariables**
> any getSuspendedVariables()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.getSuspendedVariables(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Saved variables |  -  |
|**400** | Invalid request |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **interruptSession**
> any interruptSession()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.interruptSession(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Interrupted |  -  |
|**400** | Interrupt failed |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **killSession**
> any killSession()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.killSession(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Killed |  -  |
|**400** | Kill failed |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **listSessions**
> SessionList listSessions()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

const { status, data } = await apiInstance.listSessions();
```

### Parameters
This endpoint does not have any parameters.


### Return type

**SessionList**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | List of active sessions |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **mcpWorkspaceChannel**
> mcpWorkspaceChannel()

Opens the bidirectional channel over which a window pushes its workspace\'s command catalog and foreground session, and over which the supervisor brokers agent command requests.

### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let workspaceId: string; // (default to undefined)

const { status, data } = await apiInstance.mcpWorkspaceChannel(
    workspaceId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **workspaceId** | [**string**] |  | defaults to undefined|


### Return type

void (empty response body)

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Upgraded connection |  -  |
|**400** | Invalid request |  -  |
|**401** | Unauthorized |  -  |
|**404** | Workspace not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **newSession**
> NewSession200Response newSession(newSession)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    NewSession
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let newSession: NewSession; //

const { status, data } = await apiInstance.newSession(
    newSession
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **newSession** | **NewSession**|  | |


### Return type

**NewSession200Response**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | The session ID |  -  |
|**400** | Invalid request |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **reassignSession**
> ActiveSession reassignSession(reassignSession)

Rewrites the stored record\'s workspace and client metadata, and sets its instance_id to this server\'s. Only for suspended sessions that no live supervisor holds.

### Example

```typescript
import {
    DefaultApi,
    Configuration,
    ReassignSession
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let reassignSession: ReassignSession; //

const { status, data } = await apiInstance.reassignSession(
    sessionId,
    reassignSession
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **reassignSession** | **ReassignSession**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**ActiveSession**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Reassigned |  -  |
|**400** | Invalid request (suspend_disabled, invalid_state) |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **registerMcpWorkspace**
> McpWorkspace registerMcpWorkspace(mcpWorkspaceRegistration)

Registers (or re-registers) a workspace and starts the MCP listener if it isn\'t already running. Re-registering with a known workspace ID returns the same bearer token, so agents launched from terminals that outlived the window keep working. The server keeps no state across restarts, so a caller that wants the token to outlive the server supplies the one it was issued before.

### Example

```typescript
import {
    DefaultApi,
    Configuration,
    McpWorkspaceRegistration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let mcpWorkspaceRegistration: McpWorkspaceRegistration; //

const { status, data } = await apiInstance.registerMcpWorkspace(
    mcpWorkspaceRegistration
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **mcpWorkspaceRegistration** | **McpWorkspaceRegistration**|  | |


### Return type

**McpWorkspace**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Workspace registered |  -  |
|**400** | Invalid request |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **restartSession**
> any restartSession()


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    RestartSession
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let restartSession: RestartSession; // (optional)

const { status, data } = await apiInstance.restartSession(
    sessionId,
    restartSession
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **restartSession** | **RestartSession**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Restarted |  -  |
|**500** | Restart failed |  -  |
|**401** | Unauthorized |  -  |
|**404** | Session not found |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **restoreSession**
> any restoreSession(restoreAction)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    RestoreAction
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let restoreAction: RestoreAction; //

const { status, data } = await apiInstance.restoreSession(
    sessionId,
    restoreAction
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **restoreAction** | **RestoreAction**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Done |  -  |
|**400** | Invalid request |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **resumeSession**
> ResumeResult resumeSession()


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    ResumeSession
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let resumeSession: ResumeSession; // (optional)

const { status, data } = await apiInstance.resumeSession(
    sessionId,
    resumeSession
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **resumeSession** | **ResumeSession**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**ResumeResult**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Resumed |  -  |
|**500** | Resume failed |  -  |
|**400** | Invalid request |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **serverStatus**
> ServerStatus serverStatus()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

const { status, data } = await apiInstance.serverStatus();
```

### Parameters
This endpoint does not have any parameters.


### Return type

**ServerStatus**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Server status and information |  -  |
|**400** | Error |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **setServerConfiguration**
> any setServerConfiguration(serverConfiguration)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    ServerConfiguration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let serverConfiguration: ServerConfiguration; //

const { status, data } = await apiInstance.setServerConfiguration(
    serverConfiguration
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **serverConfiguration** | **ServerConfiguration**|  | |


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Configuration updated |  -  |
|**400** | Error |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **shutdownServer**
> any shutdownServer()


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    ShutdownServer
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let shutdownServer: ShutdownServer; // (optional)

const { status, data } = await apiInstance.shutdownServer(
    shutdownServer
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **shutdownServer** | **ShutdownServer**|  | |


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Shutting down |  -  |
|**400** | Shutdown failed |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **startSession**
> any startSession()


### Example

```typescript
import {
    DefaultApi,
    Configuration
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)

const { status, data } = await apiInstance.startSession(
    sessionId
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**any**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Started |  -  |
|**500** | Start failed |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **suspendAll**
> SuspendAllResult suspendAll(suspendAll)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    SuspendAll
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let suspendAll: SuspendAll; //

const { status, data } = await apiInstance.suspendAll(
    suspendAll
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **suspendAll** | **SuspendAll**|  | |


### Return type

**SuspendAllResult**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Results |  -  |
|**409** | Refused (strict mode) |  -  |
|**400** | Invalid request |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **suspendSession**
> SuspendCheck suspendSession(suspendSession)


### Example

```typescript
import {
    DefaultApi,
    Configuration,
    SuspendSession
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let suspendSession: SuspendSession; //

const { status, data } = await apiInstance.suspendSession(
    sessionId,
    suspendSession
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **suspendSession** | **SuspendSession**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**SuspendCheck**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Dry run result |  -  |
|**202** | Suspend started |  -  |
|**409** | The session cannot be suspended |  -  |
|**400** | Invalid request |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **updateClientMetadata**
> ActiveSession updateClientMetadata(updateClientMetadata)

Replaces the client metadata of a running session and of its stored suspend record, if it has one. Clients use it to keep the metadata current, as when a notebook is renamed.

### Example

```typescript
import {
    DefaultApi,
    Configuration,
    UpdateClientMetadata
} from './api';

const configuration = new Configuration();
const apiInstance = new DefaultApi(configuration);

let sessionId: string; // (default to undefined)
let updateClientMetadata: UpdateClientMetadata; //

const { status, data } = await apiInstance.updateClientMetadata(
    sessionId,
    updateClientMetadata
);
```

### Parameters

|Name | Type | Description  | Notes|
|------------- | ------------- | ------------- | -------------|
| **updateClientMetadata** | **UpdateClientMetadata**|  | |
| **sessionId** | [**string**] |  | defaults to undefined|


### Return type

**ActiveSession**

### Authorization

No authorization required

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
|**200** | Updated |  -  |
|**400** | Invalid request (invalid_state: another server is using the stored record) |  -  |
|**404** | Session not found |  -  |
|**401** | Unauthorized |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

