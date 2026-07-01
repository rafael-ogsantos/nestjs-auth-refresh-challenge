# NestJS Auth Refresh Challenge

## Contexto

Este projeto implementa uma solução para o problema descrito no desafio técnico:

> Usuários estão sendo deslogados aleatoriamente durante o processo de renovação da sessão.

O desafio permite mockar o Supabase/GoTrue. Como não há acesso ao ambiente de produção, a investigação foi conduzida em um ambiente controlado utilizando um simulador do comportamento relevante do GoTrue.

---

# Objetivo

Investigar a hipótese apresentada no desafio:

> Uma condição de corrida durante o refresh do token pode invalidar a sessão quando múltiplas requisições utilizam o mesmo refresh token.

A solução deveria:

- reproduzir o problema;
- implementar uma estratégia de sincronização;
- validar corretamente JWTs;
- disponibilizar informações suficientes para diagnóstico através de logs;
- possuir testes automatizados.

---

# Investigação

Antes de implementar qualquer correção, foi construída uma reprodução mínima do problema.

Em vez de depender do Supabase, foi criado um simulador contendo apenas os comportamentos relevantes para esta investigação:

- Refresh Token Rotation (refresh tokens de uso único);
- emissão de um novo par de tokens após o refresh;
- janela de reutilização configurável (`reuseInterval`);
- emissão de JWTs assinados para validação pelo `JwtGuard`.

O objetivo do simulador não é reproduzir toda a implementação do GoTrue, apenas os comportamentos necessários para validar a hipótese proposta no desafio.

Durante a investigação também foi consultada a documentação oficial do Supabase Auth e parte do código-fonte do GoTrue para entender como o serviço trata refresh token rotation e reutilização de refresh tokens.

---

# Reprodução da hipótese

Sem qualquer mecanismo de sincronização, duas requisições utilizando o mesmo refresh token produzem o seguinte comportamento:

```text
Request A
    |
    +--> GoTrue
          |
          +--> ACCESS_TOKEN_2
          +--> REFRESH_TOKEN_2

Request B
    |
    +--> GoTrue
          |
          +--> refresh_token_already_used
```

Resultado:

- a primeira requisição renova a sessão;
- a segunda reutiliza um refresh token já consumido;
- o cliente pode interpretar esse erro como sessão inválida e realizar logout.

---

# Solução

A solução foi implementada utilizando **Redis Distributed Lock**.

Fluxo simplificado:

```text
                REFRESH_TOKEN_1

           ┌──────────────┐
           │              │
      Request A      Request B
           │              │
           └──────┬───────┘
                  │
        Redis Distributed Lock
                  │
       ┌──────────┴──────────┐
       │                     │
  Lock adquirido      Lock ocupado
       │                     │
       ▼                     │
 GoTrue Simulator            │
       │                     │
 ACCESS_TOKEN_2              │
 REFRESH_TOKEN_2             │
       │                     │
 salva resultado             │
 no cache                    │
       │                     │
 libera lock                 │
                             ▼
                 consulta resultado
                    no cache
                             │
                 ACCESS_TOKEN_2
                 REFRESH_TOKEN_2
```

Com essa estratégia:

- apenas uma requisição realiza o refresh;
- as demais reutilizam exatamente o mesmo resultado;
- nenhuma requisição concorrente reutiliza um refresh token já consumido.

---

# Decisões de arquitetura

## Redis Distributed Lock

As seguintes estratégias foram consideradas:

- Single Flight
- Redis Distributed Lock
- Reuse Window

Foi escolhido **Redis Distributed Lock** porque:

- funciona corretamente em ambientes com múltiplas instâncias;
- está alinhado ao contexto da vaga (Redis e sistemas distribuídos);
- elimina chamadas concorrentes ao provedor de autenticação.

---

## Cache do resultado

O lock sozinho não resolve completamente o problema.

Após concluir o refresh, o resultado é armazenado temporariamente para que requisições concorrentes reutilizem exatamente o mesmo par de tokens.

---

## Releitura do cache

Após adquirir o lock é realizada uma nova consulta ao cache.

Essa etapa elimina uma janela de corrida entre:

- verificar o cache;
- adquirir o lock.

---

## TTL do lock

O lock possui um tempo de expiração para evitar deadlocks caso o processo seja encerrado antes de liberar o lock.

Na execução normal o lock é removido imediatamente após o refresh.

O TTL atua apenas como mecanismo de segurança para evitar locks órfãos.

---

# JWT Guard

O `JwtGuard` valida:

- assinatura;
- expiração;
- issuer;
- tolerância configurável para **clock skew**.

A tolerância evita rejeições indevidas em ambientes distribuídos onde pequenas diferenças de relógio entre servidores podem ocorrer.

---

# Observabilidade

Foram adicionados logs estruturados para facilitar a investigação de problemas relacionados à autenticação.

Eventos registrados incluem:

- refresh iniciado;
- refresh concluído com sucesso;
- cache hit;
- cache hit após lock;
- timeout de lock;
- erro durante refresh;
- JWT rejeitado;
- requisições Unauthorized.

---

# Testes

Os testes estão divididos em três grupos.

## Parte 1 — Reprodução da hipótese

Valida:

- refresh tokens de uso único;
- concorrência utilizando o mesmo refresh token;
- comportamento da janela de reutilização.

---

## Parte 2 — Mitigação

Valida:

- duas requisições concorrentes recebem a mesma sessão;
- apenas uma chamada chega ao GoTrue Simulator;
- isolamento entre sessões distintas;
- tratamento de refresh token inválido.

---

## Parte 3 — JwtGuard

Valida:

- JWT válido;
- JWT expirado;
- clock skew;
- assinatura inválida.

---

# Limitações

Este projeto **não implementa toda a lógica interna do GoTrue**.

Foi construído um simulador contendo apenas os comportamentos necessários para reproduzir a hipótese proposta no desafio.

Também não foram implementadas estratégias mais avançadas como:

- lock renewal;
- Redlock;
- recuperação após falhas entre o provedor de autenticação e o cache.

Essas melhorias seriam evoluções naturais para um ambiente de produção.

---

# Como executar

Instale as dependências:

```bash
npm install
```

Inicie a aplicação:

```bash
npm run start:dev
```

> **Requer Redis rodando localmente** (`localhost:6379`). Sem Redis, a aplicação sobe normalmente mas `POST /auth/refresh` retorna 503.
>
> Para subir rapidamente: `docker run -p 6379:6379 redis:alpine`

---

# Executar os testes

```bash
npm test
```

> Os testes usam `ioredis-mock` e **não requerem Redis** nem nenhum serviço externo.

---

# Estrutura do projeto

```text
src/
├── auth/
│   ├── guards/
│   ├── interceptors/
│   ├── auth.controller.ts
│   ├── auth.module.ts
│   ├── auth.service.ts
│   └── redis.token.ts
├── gotrue-simulator/
│   ├── gotrue-simulator.controller.ts
│   ├── gotrue-simulator.module.ts
│   └── gotrue-simulator.service.ts
├── app.module.ts
└── main.ts

test/
└── concurrent-refresh.e2e-spec.ts
```

---

# Considerações finais

O foco desta implementação não foi reproduzir integralmente o GoTrue, mas investigar a hipótese apresentada no desafio, reproduzir o comportamento em um ambiente controlado e implementar uma estratégia de sincronização que elimine a invalidação indevida da sessão.

Durante a implementação foram avaliadas diferentes alternativas de sincronização, optando por Redis Distributed Lock por sua aderência ao contexto da vaga e por continuar correta em cenários de escalabilidade horizontal.


# Referências

- [Supabase Auth – Sessions](https://supabase.com/docs/guides/auth/sessions)
- [Supabase Auth (GoTrue) – Código-fonte](https://github.com/supabase/auth)
- [NestJS Authentication](https://docs.nestjs.com/security/authentication)
- [Redis Distributed Locks (Redlock)](https://redis.io/docs/latest/develop/use/patterns/distributed-locks/)