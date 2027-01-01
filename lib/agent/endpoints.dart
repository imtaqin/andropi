import 'agent_client.dart';

/// One model an endpoint serves.
class EndpointModel {
  EndpointModel({required this.id, this.name, this.contextWindow, this.maxTokens, this.reasoning = false, this.vision = false});

  factory EndpointModel.fromJson(Map<String, dynamic> j) => EndpointModel(
    id: j['id'] as String,
    name: j['name'] as String?,
    contextWindow: (j['contextWindow'] as num?)?.toInt(),
    maxTokens: (j['maxTokens'] as num?)?.toInt(),
    reasoning: j['reasoning'] == true,
    vision: j['vision'] == true,
  );

  String id;
  String? name;
  int? contextWindow;
  int? maxTokens;
  bool reasoning;
  bool vision;

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': ?name,
    'contextWindow': ?contextWindow,
    'maxTokens': ?maxTokens,
    'reasoning': reasoning,
    'vision': vision,
  };
}

/// A custom provider the user added by base URL.
class Endpoint {
  Endpoint(this.json);
  final Map<String, dynamic> json;

  String get id => json['id'] as String;
  String get name => json['name'] as String? ?? id;
  String get api => json['api'] as String? ?? 'openai-completions';
  String get baseUrl => json['baseUrl'] as String? ?? '';
  bool get hasKey => json['hasKey'] == true;
  Map<String, String> get headers => ((json['headers'] as Map?) ?? const {}).map((k, v) => MapEntry('$k', '$v'));
  List<EndpointModel> get models =>
      ((json['models'] as List?) ?? const []).map((m) => EndpointModel.fromJson((m as Map).cast<String, dynamic>())).toList();
}

class EndpointPreset {
  EndpointPreset(this.json);
  final Map<String, dynamic> json;

  String get id => json['id'] as String;
  String get name => json['name'] as String;
  String get api => json['api'] as String;
  String get baseUrl => json['baseUrl'] as String? ?? '';
  String? get keyUrl => json['keyUrl'] as String?;
  bool get generic => id.startsWith('custom') || baseUrl.isEmpty || baseUrl == 'http://';
}

class ModelRef {
  const ModelRef(this.provider, this.model);
  factory ModelRef.fromJson(Map<String, dynamic> j) => ModelRef(j['provider'] as String, j['model'] as String);
  final String provider;
  final String model;
  String get key => '$provider/$model';
  Map<String, dynamic> toJson() => {'provider': provider, 'model': model};
}

/// A virtual model that picks a real one for every request.
class ModelRouter {
  ModelRouter({
    this.id,
    required this.name,
    required this.primary,
    this.fast,
    this.vision,
    this.failover = const [],
    this.smart = true,
  });

  factory ModelRouter.fromJson(Map<String, dynamic> j) {
    ModelRef? ref(Object? v) => v is Map ? ModelRef.fromJson(v.cast<String, dynamic>()) : null;
    return ModelRouter(
      id: j['id'] as String?,
      name: j['name'] as String? ?? 'Auto',
      primary: ref(j['primary'])!,
      fast: ref(j['fast']),
      vision: ref(j['vision']),
      failover: [for (final f in (j['failover'] as List? ?? const [])) ?ref(f)],
      smart: j['smart'] != false,
    );
  }

  String? id;
  String name;
  ModelRef primary;
  ModelRef? fast;
  ModelRef? vision;
  List<ModelRef> failover;
  bool smart;

  Map<String, dynamic> toJson() => {
    'id': ?id,
    'name': name,
    'primary': primary.toJson(),
    'fast': fast?.toJson(),
    'vision': vision?.toJson(),
    'failover': [for (final f in failover) f.toJson()],
    'smart': smart,
  };
}

/// Host calls for custom endpoints, base URL overrides, routers and instructions.
class EndpointsApi {
  EndpointsApi(this.client);
  final AgentClient client;

  Map<String, dynamic> _m(Object? v) => (v as Map).cast<String, dynamic>();

  Future<({List<Endpoint> endpoints, Map<String, String> overrides, List<EndpointPreset> presets})> list() async {
    final r = _m(await client.call('endpoints'));
    return (
      endpoints: [for (final e in r['endpoints'] as List) Endpoint(_m(e))],
      overrides: ((r['overrides'] as Map?) ?? const {}).map((k, v) => MapEntry('$k', '$v')),
      presets: [for (final p in r['presets'] as List) EndpointPreset(_m(p))],
    );
  }

  Future<List<EndpointModel>> fetchModels({
    String? endpointId,
    required String api,
    required String baseUrl,
    String? apiKey,
    Map<String, String>? headers,
  }) async {
    final list = await client.call<List>('endpoint_fetch_models', {
      'endpointId': ?endpointId,
      'api': api,
      'baseUrl': baseUrl,
      if (apiKey != null && apiKey.isNotEmpty) 'apiKey': apiKey,
      'headers': ?headers,
    });
    return [for (final m in list) EndpointModel.fromJson(_m(m))];
  }

  Future<String> save(Map<String, dynamic> endpoint) async =>
      _m(await client.call('endpoint_save', {'endpoint': endpoint}))['id'] as String;

  Future<void> delete(String id) => client.call('endpoint_delete', {'endpointId': id});

  Future<({bool ok, String text, int ms})> test(String provider, String model) async {
    final r = _m(await client.call('endpoint_test', {'provider': provider, 'model': model}));
    return (
      ok: r['ok'] == true,
      text: (r['ok'] == true ? r['reply'] : r['error'])?.toString() ?? '',
      ms: (r['ms'] as num?)?.toInt() ?? 0,
    );
  }

  Future<void> setBaseUrl(String provider, String baseUrl) =>
      client.call('provider_base_url', {'provider': provider, 'baseUrl': baseUrl});

  Future<List<ModelRouter>> routers() async => [
    for (final r in await client.call<List>('routers')) ModelRouter.fromJson(_m(r)),
  ];

  Future<ModelRouter> saveRouter(ModelRouter r) async =>
      ModelRouter.fromJson(_m(_m(await client.call('router_save', {'router': r.toJson()}))['router']));

  Future<void> deleteRouter(String id) => client.call('router_delete', {'routerId': id});

  Future<String> instructions() async => _m(await client.call('instructions_get'))['text'] as String? ?? '';

  Future<void> setInstructions(String text) => client.call('instructions_set', {'text': text});

  Future<String> exportMarkdown() async => _m(await client.call('export_markdown'))['path'] as String;

  Future<({int? before, int? after})> compact() async {
    final r = _m(await client.call('compact'));
    return (before: (r['before'] as num?)?.toInt(), after: (r['after'] as num?)?.toInt());
  }
}
