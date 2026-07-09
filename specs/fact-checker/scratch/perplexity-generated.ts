import { makeApi, Zodios, type ZodiosOptions } from '@zodios/core';
import { z } from 'zod';

const ResponseFormatText = z.object({ type: z.string() }).passthrough();
const JSONSchema = z
  .object({
    schema: z.object({}).partial().passthrough(),
    name: z.union([z.string(), z.null()]).optional().default('schema'),
    description: z.union([z.string(), z.null()]).optional(),
    strict: z.union([z.boolean(), z.null()]).optional().default(true),
  })
  .passthrough();
const ResponseFormatJSONSchema = z
  .object({ type: z.string(), json_schema: JSONSchema })
  .passthrough();
const ChatMessageRole = z.enum(['system', 'user', 'assistant', 'tool']);
const ChatMessageContentTextChunk = z.object({ type: z.string(), text: z.string() }).passthrough();
const URL = z.object({ url: z.string() }).passthrough();
const ChatMessageContentImageChunk = z
  .object({ type: z.string(), image_url: z.union([URL, z.string()]) })
  .passthrough();
const ChatMessageContentFileChunk = z
  .object({
    type: z.string(),
    file_url: z.union([URL, z.string()]),
    file_name: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const ChatMessageContentPDFChunk = z
  .object({ type: z.string(), pdf_url: z.union([URL, z.string()]) })
  .passthrough();
const VideoURL = z
  .object({
    url: z.string(),
    frame_interval: z.union([z.string(), z.number()]).optional().default(25),
  })
  .passthrough();
const ChatMessageContentVideoChunk = z
  .object({ type: z.string(), video_url: z.union([VideoURL, z.string()]) })
  .passthrough();
const ChatMessage_Input = z
  .object({
    role: ChatMessageRole,
    content: z.union([
      z.string(),
      z.array(
        z.union([
          ChatMessageContentTextChunk,
          ChatMessageContentImageChunk,
          ChatMessageContentFileChunk,
          ChatMessageContentPDFChunk,
          ChatMessageContentVideoChunk,
        ]),
      ),
      z.null(),
    ]),
  })
  .passthrough();
const UserLocation = z
  .object({
    latitude: z.union([z.number(), z.null()]),
    longitude: z.union([z.number(), z.null()]),
    country: z.union([z.string(), z.null()]),
    city: z.union([z.string(), z.null()]),
    region: z.union([z.string(), z.null()]),
  })
  .partial()
  .passthrough();
const WebSearchOptions = z
  .object({
    search_context_size: z.enum(['low', 'medium', 'high']).default('low'),
    search_type: z.union([z.enum(['fast', 'pro', 'auto']), z.null()]),
    user_location: z.union([UserLocation, z.null()]),
    image_results_enhanced_relevance: z.boolean().default(false),
  })
  .partial()
  .passthrough();
const ApiChatCompletionsRequest = z
  .object({
    max_tokens: z.union([z.number(), z.null()]).optional(),
    model: z.enum(['sonar', 'sonar-pro', 'sonar-deep-research', 'sonar-reasoning-pro']),
    stream: z.union([z.boolean(), z.null()]).optional().default(false),
    stop: z.union([z.string(), z.array(z.string()), z.null()]).optional(),
    temperature: z.union([z.number(), z.null()]).optional(),
    top_p: z.union([z.number(), z.null()]).optional(),
    response_format: z.union([ResponseFormatText, ResponseFormatJSONSchema, z.null()]).optional(),
    messages: z.array(ChatMessage_Input),
    web_search_options: WebSearchOptions.optional(),
    search_mode: z.union([z.enum(['web', 'academic', 'sec']), z.null()]).optional(),
    return_images: z.union([z.boolean(), z.null()]).optional(),
    return_related_questions: z.union([z.boolean(), z.null()]).optional(),
    enable_search_classifier: z.union([z.boolean(), z.null()]).optional(),
    disable_search: z.union([z.boolean(), z.null()]).optional(),
    search_domain_filter: z.union([z.array(z.string()), z.null()]).optional(),
    search_language_filter: z.union([z.array(z.string()), z.null()]).optional(),
    search_recency_filter: z
      .union([z.enum(['hour', 'day', 'week', 'month', 'year']), z.null()])
      .optional(),
    search_after_date_filter: z.union([z.string(), z.null()]).optional(),
    search_before_date_filter: z.union([z.string(), z.null()]).optional(),
    last_updated_before_filter: z.union([z.string(), z.null()]).optional(),
    last_updated_after_filter: z.union([z.string(), z.null()]).optional(),
    image_format_filter: z.union([z.array(z.string()), z.null()]).optional(),
    image_domain_filter: z.union([z.array(z.string()), z.null()]).optional(),
    stream_mode: z.enum(['full', 'concise']).optional().default('full'),
    reasoning_effort: z.union([z.enum(['minimal', 'low', 'medium', 'high']), z.null()]).optional(),
    language_preference: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const Cost = z
  .object({
    input_tokens_cost: z.number(),
    output_tokens_cost: z.number(),
    reasoning_tokens_cost: z.union([z.number(), z.null()]).optional(),
    request_cost: z.union([z.number(), z.null()]).optional(),
    citation_tokens_cost: z.union([z.number(), z.null()]).optional(),
    search_queries_cost: z.union([z.number(), z.null()]).optional(),
    total_cost: z.number(),
  })
  .passthrough();
const UsageInfo = z
  .object({
    prompt_tokens: z.number().int(),
    completion_tokens: z.number().int(),
    total_tokens: z.number().int(),
    search_context_size: z.union([z.string(), z.null()]).optional(),
    citation_tokens: z.union([z.number(), z.null()]).optional(),
    num_search_queries: z.union([z.number(), z.null()]).optional(),
    reasoning_tokens: z.union([z.number(), z.null()]).optional(),
    cost: Cost,
  })
  .passthrough();
const ChatMessage_Output = z
  .object({
    role: ChatMessageRole,
    content: z.union([
      z.string(),
      z.array(
        z.union([
          ChatMessageContentTextChunk,
          ChatMessageContentImageChunk,
          ChatMessageContentFileChunk,
          ChatMessageContentPDFChunk,
          ChatMessageContentVideoChunk,
        ]),
      ),
      z.null(),
    ]),
  })
  .passthrough();
const Choice = z
  .object({
    index: z.number().int(),
    finish_reason: z.union([z.enum(['stop', 'length']), z.null()]).optional(),
    message: ChatMessage_Output,
    delta: ChatMessage_Output,
  })
  .passthrough();
const ApiPublicSearchResult = z
  .object({
    title: z.string(),
    url: z.string(),
    date: z.union([z.string(), z.null()]).optional(),
    last_updated: z.union([z.string(), z.null()]).optional(),
    snippet: z.string().optional().default(''),
    source: z.enum(['web', 'attachment']).optional().default('web'),
  })
  .passthrough();
const ImageResult = z
  .object({
    image_url: z.string(),
    origin_url: z.string(),
    title: z.string(),
    width: z.number().int(),
    height: z.number().int(),
  })
  .passthrough();
const CompletionResponse = z
  .object({
    id: z.string(),
    model: z.string(),
    created: z.number().int(),
    usage: z.union([UsageInfo, z.null()]).optional(),
    object: z.string().optional().default('chat.completion'),
    choices: z.array(Choice),
    citations: z.union([z.array(z.string()), z.null()]).optional(),
    search_results: z.union([z.array(ApiPublicSearchResult), z.null()]).optional(),
    images: z.union([z.array(ImageResult), z.null()]).optional(),
    related_questions: z.union([z.array(z.string()), z.null()]).optional(),
  })
  .passthrough();
const ValidationError = z
  .object({ loc: z.array(z.union([z.string(), z.number()])), msg: z.string(), type: z.string() })
  .passthrough();
const HTTPValidationError = z
  .object({ detail: z.array(ValidationError) })
  .partial()
  .passthrough();
const SearchDomainFilter = z
  .object({ search_domain_filter: z.array(z.string().max(253)).max(20) })
  .partial()
  .passthrough();
const Date = z.string();
const SearchRecencyFilter = z.enum(['hour', 'day', 'week', 'month', 'year']);
const DateFilters = z
  .object({
    last_updated_after_filter: Date,
    last_updated_before_filter: Date,
    search_after_date_filter: Date,
    search_before_date_filter: Date,
    search_recency_filter: SearchRecencyFilter,
  })
  .partial()
  .passthrough();
const ApiSearchRequest = z
  .object({
    country: z.string().min(2).max(2).optional(),
    max_results: z.number().int().gte(1).lte(20).optional().default(10),
    max_tokens: z.number().int().gte(1).lte(1000000).optional().default(10000),
    max_tokens_per_page: z.number().int().gte(1).lte(1000000).optional().default(4096),
    query: z.union([z.string(), z.array(z.string())]),
    search_language_filter: z.array(z.string().min(2).max(2)).max(20).optional(),
  })
  .passthrough()
  .and(SearchDomainFilter)
  .and(DateFilters);
const ApiSearchPage = z
  .object({
    title: z.string(),
    url: z.string(),
    snippet: z.string(),
    date: z.union([z.string(), z.null()]).optional(),
    last_updated: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const ApiSearchResponse = z
  .object({
    results: z.array(ApiSearchPage),
    id: z.string(),
    server_time: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const EmbeddingsRequest = z
  .object({
    input: z.union([z.string(), z.array(z.string().min(1))]),
    model: z.enum(['pplx-embed-v1-0.6b', 'pplx-embed-v1-4b']),
    dimensions: z.number().int().gte(128).lte(2560).optional(),
    encoding_format: z.enum(['base64_int8', 'base64_binary']).optional().default('base64_int8'),
  })
  .passthrough();
const EmbeddingObject = z
  .object({ object: z.string(), index: z.number().int(), embedding: z.string() })
  .partial()
  .passthrough();
const EmbeddingsUsage = z
  .object({
    prompt_tokens: z.number().int(),
    total_tokens: z.number().int(),
    cost: z
      .object({ input_cost: z.number(), total_cost: z.number(), currency: z.literal('USD') })
      .partial()
      .passthrough(),
  })
  .partial()
  .passthrough();
const EmbeddingsResponse = z
  .object({
    object: z.string(),
    data: z.array(EmbeddingObject),
    model: z.string(),
    usage: EmbeddingsUsage,
  })
  .partial()
  .passthrough();
const ContextualizedEmbeddingsRequest = z
  .object({
    input: z
      .array(z.array(z.string().min(1)).min(1))
      .min(1)
      .max(512),
    model: z.enum(['pplx-embed-context-v1-0.6b', 'pplx-embed-context-v1-4b']),
    dimensions: z.number().int().gte(128).lte(2560).optional(),
    encoding_format: z.enum(['base64_int8', 'base64_binary']).optional().default('base64_int8'),
  })
  .passthrough();
const ContextualizedEmbeddingObject = z
  .object({ object: z.string(), index: z.number().int(), data: z.array(EmbeddingObject) })
  .partial()
  .passthrough();
const ContextualizedEmbeddingsResponse = z
  .object({
    object: z.string(),
    data: z.array(ContextualizedEmbeddingObject),
    model: z.string(),
    usage: EmbeddingsUsage,
  })
  .partial()
  .passthrough();
const AsyncProcessingStatus = z.enum(['CREATED', 'IN_PROGRESS', 'COMPLETED', 'FAILED']);
const AsyncApiChatCompletionsResponse = z
  .object({
    id: z.string(),
    model: z.string(),
    created_at: z.number().int(),
    started_at: z.union([z.number(), z.null()]).optional(),
    completed_at: z.union([z.number(), z.null()]).optional(),
    response: z.union([CompletionResponse, z.null()]).optional(),
    failed_at: z.union([z.number(), z.null()]).optional(),
    error_message: z.union([z.string(), z.null()]).optional(),
    status: AsyncProcessingStatus,
  })
  .passthrough();
const AsyncApiChatCompletionsResponseSummary = z
  .object({
    id: z.string(),
    created_at: z.number().int(),
    started_at: z.union([z.number(), z.null()]).optional(),
    completed_at: z.union([z.number(), z.null()]).optional(),
    failed_at: z.union([z.number(), z.null()]).optional(),
    model: z.string(),
    status: AsyncProcessingStatus,
  })
  .passthrough();
const ListAsyncApiChatCompletionsResponse = z
  .object({
    next_token: z.union([z.string(), z.null()]).optional(),
    requests: z.array(AsyncApiChatCompletionsResponseSummary),
  })
  .passthrough();
const AsyncApiChatCompletionsRequest = z
  .object({
    request: ApiChatCompletionsRequest,
    idempotency_key: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const InputContentPart = z
  .object({
    image_url: z.string().max(2048).optional(),
    text: z.string().optional(),
    type: z.enum(['input_text', 'input_image']),
  })
  .passthrough();
const InputContent = z.union([z.string(), z.array(InputContentPart)]);
const InputMessage = z
  .object({
    content: InputContent,
    role: z.enum(['user', 'assistant', 'system', 'developer']),
    type: z.literal('message'),
  })
  .passthrough();
const FunctionCallOutputInput = z
  .object({
    call_id: z.string(),
    name: z.string().optional(),
    output: z.string(),
    thought_signature: z.string().optional(),
    type: z.literal('function_call_output'),
  })
  .passthrough();
const FunctionCallInput = z
  .object({
    arguments: z.string(),
    call_id: z.string(),
    name: z.string(),
    thought_signature: z.string().optional(),
    type: z.literal('function_call'),
  })
  .passthrough();
const InputItem = z.discriminatedUnion('type', [
  InputMessage,
  FunctionCallOutputInput,
  FunctionCallInput,
]);
const Input = z.union([z.string(), z.array(InputItem)]);
const ReasoningConfig = z
  .object({ effort: z.enum(['low', 'medium', 'high']) })
  .partial()
  .passthrough();
const JSONSchemaFormat = z
  .object({
    description: z.string().optional(),
    name: z.string().min(1).max(64),
    schema: z.object({}).partial().passthrough(),
    strict: z.boolean().optional(),
  })
  .passthrough();
const ResponseFormat = z
  .object({ json_schema: JSONSchemaFormat.optional(), type: z.literal('json_schema') })
  .passthrough();
const WebSearchFilters = SearchDomainFilter.and(DateFilters);
const ToolUserLocation = z
  .object({
    city: z.string(),
    country: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    region: z.string(),
  })
  .partial()
  .passthrough();
const WebSearchTool = z
  .object({
    filters: WebSearchFilters.optional(),
    max_tokens: z.number().int().optional(),
    max_tokens_per_page: z.number().int().optional(),
    type: z.literal('web_search'),
    user_location: ToolUserLocation.optional(),
  })
  .passthrough();
const FinanceSearchTool = z.object({ type: z.literal('finance_search') }).passthrough();
const PeopleSearchTool = z.object({ type: z.literal('people_search') }).passthrough();
const FetchUrlTool = z
  .object({ max_urls: z.number().int().gte(1).lte(10).optional(), type: z.literal('fetch_url') })
  .passthrough();
const FunctionTool = z
  .object({
    description: z.string().optional(),
    name: z.string(),
    parameters: z.object({}).partial().passthrough().optional(),
    strict: z.boolean().optional(),
    type: z.literal('function'),
  })
  .passthrough();
const Tool = z.discriminatedUnion('type', [
  WebSearchTool,
  FinanceSearchTool,
  PeopleSearchTool,
  FetchUrlTool,
  FunctionTool,
]);
const ResponsesRequest = z
  .object({
    input: Input,
    instructions: z.string().optional(),
    language_preference: z.string().optional(),
    max_output_tokens: z.number().int().gte(1).optional(),
    max_steps: z.number().int().gte(1).lte(10).optional(),
    model: z.string().optional(),
    models: z.array(z.string()).min(1).max(5).optional(),
    preset: z.string().optional(),
    reasoning: ReasoningConfig.optional(),
    response_format: ResponseFormat.optional(),
    stream: z.boolean().optional(),
    tools: z.array(Tool).optional(),
  })
  .passthrough();
const ErrorInfo = z
  .object({ code: z.string().optional(), message: z.string(), type: z.string().optional() })
  .passthrough();
const ResponsesObjectType = z.literal('response');
const Annotation = z
  .object({
    end_index: z.number().int(),
    start_index: z.number().int(),
    title: z.string(),
    type: z.string(),
    url: z.string(),
  })
  .partial()
  .passthrough();
const ContentPartType = z.literal('output_text');
const ContentPart = z
  .object({ annotations: z.array(Annotation).optional(), text: z.string(), type: ContentPartType })
  .passthrough();
const RoleType = z.literal('assistant');
const Status = z.enum(['completed', 'failed', 'in_progress', 'requires_action']);
const MessageOutputItem = z
  .object({
    content: z.array(ContentPart),
    id: z.string(),
    role: RoleType,
    status: Status,
    type: z.literal('message'),
  })
  .passthrough();
const SearchSource = z.literal('web');
const SearchResult = z
  .object({
    date: z.string().optional(),
    id: z.number().int(),
    last_updated: z.string().optional(),
    snippet: z.string(),
    source: SearchSource.optional(),
    title: z.string(),
    url: z.string(),
  })
  .passthrough();
const SearchResultsOutputItem = z
  .object({
    queries: z.array(z.string()).optional(),
    results: z.array(SearchResult),
    type: z.literal('search_results'),
  })
  .passthrough();
const UrlContent = z
  .object({ snippet: z.string(), title: z.string(), url: z.string() })
  .passthrough();
const FetchUrlResultsOutputItem = z
  .object({ contents: z.array(UrlContent), type: z.literal('fetch_url_results') })
  .passthrough();
const FunctionCallOutputItem = z
  .object({
    arguments: z.string(),
    call_id: z.string(),
    id: z.string(),
    name: z.string(),
    status: Status,
    thought_signature: z.string().optional(),
    type: z.literal('function_call'),
  })
  .passthrough();
const OutputItem = z.discriminatedUnion('type', [
  MessageOutputItem,
  SearchResultsOutputItem,
  FetchUrlResultsOutputItem,
  FunctionCallOutputItem,
]);
const Currency = z.literal('USD');
const ResponsesCost = z
  .object({
    cache_creation_cost: z.number().optional(),
    cache_read_cost: z.number().optional(),
    currency: Currency,
    input_cost: z.number(),
    output_cost: z.number(),
    tool_calls_cost: z.number().optional(),
    total_cost: z.number(),
  })
  .passthrough();
const ToolCallDetails = z.object({ invocation: z.number().int() }).partial().passthrough();
const ResponsesUsage = z
  .object({
    cost: ResponsesCost.optional(),
    input_tokens: z.number().int(),
    input_tokens_details: z
      .object({
        cache_creation_input_tokens: z.number().int(),
        cache_read_input_tokens: z.number().int(),
      })
      .partial()
      .passthrough()
      .optional(),
    output_tokens: z.number().int(),
    tool_calls_details: z.record(ToolCallDetails).optional(),
    total_tokens: z.number().int(),
  })
  .passthrough();
const ResponsesResponse = z
  .object({
    created_at: z.number().int(),
    error: ErrorInfo.optional(),
    id: z.string(),
    model: z.string(),
    object: ResponsesObjectType,
    output: z.array(OutputItem),
    status: Status,
    usage: ResponsesUsage.optional(),
  })
  .passthrough();
const Model = z
  .object({
    id: z.string(),
    object: z.literal('model'),
    created: z.number().int(),
    owned_by: z.string(),
  })
  .passthrough();
const ListModelsResponse = z
  .object({ object: z.literal('list'), data: z.array(Model) })
  .passthrough();

export const schemas = {
  ResponseFormatText,
  JSONSchema,
  ResponseFormatJSONSchema,
  ChatMessageRole,
  ChatMessageContentTextChunk,
  URL,
  ChatMessageContentImageChunk,
  ChatMessageContentFileChunk,
  ChatMessageContentPDFChunk,
  VideoURL,
  ChatMessageContentVideoChunk,
  ChatMessage_Input,
  UserLocation,
  WebSearchOptions,
  ApiChatCompletionsRequest,
  Cost,
  UsageInfo,
  ChatMessage_Output,
  Choice,
  ApiPublicSearchResult,
  ImageResult,
  CompletionResponse,
  ValidationError,
  HTTPValidationError,
  SearchDomainFilter,
  Date,
  SearchRecencyFilter,
  DateFilters,
  ApiSearchRequest,
  ApiSearchPage,
  ApiSearchResponse,
  EmbeddingsRequest,
  EmbeddingObject,
  EmbeddingsUsage,
  EmbeddingsResponse,
  ContextualizedEmbeddingsRequest,
  ContextualizedEmbeddingObject,
  ContextualizedEmbeddingsResponse,
  AsyncProcessingStatus,
  AsyncApiChatCompletionsResponse,
  AsyncApiChatCompletionsResponseSummary,
  ListAsyncApiChatCompletionsResponse,
  AsyncApiChatCompletionsRequest,
  InputContentPart,
  InputContent,
  InputMessage,
  FunctionCallOutputInput,
  FunctionCallInput,
  InputItem,
  Input,
  ReasoningConfig,
  JSONSchemaFormat,
  ResponseFormat,
  WebSearchFilters,
  ToolUserLocation,
  WebSearchTool,
  FinanceSearchTool,
  PeopleSearchTool,
  FetchUrlTool,
  FunctionTool,
  Tool,
  ResponsesRequest,
  ErrorInfo,
  ResponsesObjectType,
  Annotation,
  ContentPartType,
  ContentPart,
  RoleType,
  Status,
  MessageOutputItem,
  SearchSource,
  SearchResult,
  SearchResultsOutputItem,
  UrlContent,
  FetchUrlResultsOutputItem,
  FunctionCallOutputItem,
  OutputItem,
  Currency,
  ResponsesCost,
  ToolCallDetails,
  ResponsesUsage,
  ResponsesResponse,
  Model,
  ListModelsResponse,
};

const endpoints = makeApi([
  {
    method: 'post',
    path: '/search',
    alias: 'search_search_post',
    description: `Search the web and retrieve relevant web page contents.`,
    requestFormat: 'json',
    parameters: [
      {
        name: 'body',
        type: 'Body',
        schema: ApiSearchRequest,
      },
    ],
    response: ApiSearchResponse,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: 'post',
    path: '/v1/agent',
    alias: 'createAgent',
    description: `Generate a response for the provided input with optional web search and reasoning.`,
    requestFormat: 'json',
    parameters: [
      {
        name: 'body',
        type: 'Body',
        schema: ResponsesRequest,
      },
    ],
    response: ResponsesResponse,
  },
  {
    method: 'get',
    path: '/v1/async/sonar',
    alias: 'list_async_chat_completions_async_chat_completions_get',
    description: `Retrieve a list of all asynchronous chat completion requests for a given user.`,
    requestFormat: 'json',
    response: ListAsyncApiChatCompletionsResponse,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: 'post',
    path: '/v1/async/sonar',
    alias: 'create_async_chat_completions_async_chat_completions_post',
    description: `Submit an asynchronous chat completion request.`,
    requestFormat: 'json',
    parameters: [
      {
        name: 'body',
        type: 'Body',
        schema: AsyncApiChatCompletionsRequest,
      },
    ],
    response: AsyncApiChatCompletionsResponse,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: 'get',
    path: '/v1/async/sonar/:api_request',
    alias: 'get_async_chat_completion_response_async_chat_completions__api_request__get',
    description: `Retrieve the response for a given asynchronous chat completion request.`,
    requestFormat: 'json',
    parameters: [
      {
        name: 'api_request',
        type: 'Path',
        schema: z.string(),
      },
    ],
    response: AsyncApiChatCompletionsResponse,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: 'post',
    path: '/v1/contextualizedembeddings',
    alias: 'contextualized_embeddings_v1_contextualizedembeddings_post',
    description: `Generate contextualized embeddings for document chunks. Chunks from the same document share context awareness, improving retrieval quality for document-based applications.`,
    requestFormat: 'json',
    parameters: [
      {
        name: 'body',
        type: 'Body',
        schema: ContextualizedEmbeddingsRequest,
      },
    ],
    response: ContextualizedEmbeddingsResponse,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: 'post',
    path: '/v1/embeddings',
    alias: 'embeddings_v1_embeddings_post',
    description: `Generate embeddings for a list of texts. Use these embeddings for semantic search, clustering, and other machine learning applications.`,
    requestFormat: 'json',
    parameters: [
      {
        name: 'body',
        type: 'Body',
        schema: EmbeddingsRequest,
      },
    ],
    response: EmbeddingsResponse,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: 'get',
    path: '/v1/models',
    alias: 'listModels',
    description: `List the models available for the Agent API. Returns model identifiers that can be used with the &#x60;POST /v1/agent&#x60; endpoint. The response follows the OpenAI List Models format for compatibility with third-party tools.`,
    requestFormat: 'json',
    response: ListModelsResponse,
  },
  {
    method: 'post',
    path: '/v1/sonar',
    alias: 'chat_completions_chat_completions_post',
    description: `Generate a chat completion response for the given conversation.`,
    requestFormat: 'json',
    parameters: [
      {
        name: 'body',
        type: 'Body',
        schema: ApiChatCompletionsRequest,
      },
    ],
    response: CompletionResponse,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
]);

export const api = new Zodios(endpoints);

export function createApiClient(baseUrl: string, options?: ZodiosOptions) {
  return new Zodios(baseUrl, endpoints, options);
}
