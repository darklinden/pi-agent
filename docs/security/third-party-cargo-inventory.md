# Third-party Cargo dependency provenance

This inventory covers the two built-from-source CLI inputs tracked at their reviewed commits. It was generated from `cargo metadata --locked --format-version 1` and each pinned `Cargo.lock`; metadata resolution downloaded crate sources to ignored scratch storage but did not compile or execute any crate. License strings are recorded verbatim from each package manifest. `NOASSERTION` means the owning workspace package declares no license and no LICENSE file is present at its pinned commit.

The machine-readable runtime baseline is [`assets/third-party-baseline.json`](../../assets/third-party-baseline.json); the review and residual-risk record is [`docs/security/third-party-plugins.md`](third-party-plugins.md).

## `ai-bridge`

- Pinned commit: `2873a11a714b7be5b136085ab683758cead29d85`
- `Cargo.lock` SHA-256: `ba8bfbb61b42ad025591b0b20a8838cbbeb55000b878844b7d4eda3e3cfe22e0`
- Packages: 202 total (201 crates.io registry packages plus the workspace package `ai-bridge`)
- Registry packages with a declared license: 201 of 201

| Package | Version | Declared license | Cargo.lock checksum |
| --- | --- | --- | --- |
| `aho-corasick` | 1.1.4 | Unlicense OR MIT | `ddd31a130427c27518df266943a5308ed92d4b226cc639f5a8f1002816174301` |
| `ai-bridge` | 0.1.0 | NOASSERTION | `—` |
| `async-stream` | 0.3.6 | MIT | `0b5a71a6f37880a80d1d7f19efd781e4b5de42c88f0722cc13bcb6cc2cfe8476` |
| `async-stream-impl` | 0.3.6 | MIT | `c7c24de15d275a1ecfd47a380fb4d5ec9bfe0933f309ed5e705b775596a3574d` |
| `async-trait` | 0.1.91 | MIT OR Apache-2.0 | `ae36dc4177970ef04fde5178d3e2429882def40e57a451f919c098f72baa6cec` |
| `atomic-waker` | 1.1.2 | Apache-2.0 OR MIT | `1505bd5d3d116872e7271a6d4e16d81d0c8570876c8de68093a09ac269d8aac0` |
| `axum` | 0.7.9 | MIT | `edca88bc138befd0323b20752846e6587272d3b03b0343c8ea28a6f819e6e71f` |
| `axum-core` | 0.4.5 | MIT | `09f2bd6146b97ae3359fa0cc6d6b376d9539582c7b4220f041a33ec24c226199` |
| `base64` | 0.22.1 | MIT OR Apache-2.0 | `72b3254f16251a8381aa12e40e3c4d2f0199f8c6508fbecb9d91f575e0fbb8c6` |
| `bitflags` | 2.13.1 | MIT OR Apache-2.0 | `b588b76d00fde79687d7646a9b5bdf3cc0f655e0bbd080335a95d7e96f3587da` |
| `bumpalo` | 3.20.3 | MIT OR Apache-2.0 | `72f5acc6cb2ba439de613abc23857ec3d78374d8ed5ac84e9d11336e87da8649` |
| `bytes` | 1.12.1 | MIT | `fc652a48c352aef3ea3aed32080501cf3ef6ed5da78602a020c991775b0aff04` |
| `cc` | 1.4.0 | MIT OR Apache-2.0 | `5add81bb678e6cb321aff7fa0dc7689ad82b112dbc032cea19f91d6b8e3582b9` |
| `cfg-if` | 1.0.4 | MIT OR Apache-2.0 | `9330f8b2ff13f34540b44e946ef35111825727b38d33286ef986142615121801` |
| `cfg_aliases` | 0.2.2 | MIT | `f079e83a288787bcd14a6aea84cee5c87a67c5a3e660c30f557a3d24761b3527` |
| `chacha20` | 0.10.1 | MIT OR Apache-2.0 | `d524456ba66e72eb8b115ff89e01e497f8e6d11d78b70b1aa13c0fbd97540a81` |
| `core-foundation` | 0.10.1 | MIT OR Apache-2.0 | `b2a6cd9ae233e7f62ba4e9353e81a88df7fc8a5987b8d445b4d90c879bd156f6` |
| `core-foundation` | 0.9.4 | MIT OR Apache-2.0 | `91e195e091a93c46f7102ec7818a2aa394e1e1771c3ab4825963fa03e45afb8f` |
| `core-foundation-sys` | 0.8.7 | MIT OR Apache-2.0 | `773648b94d0e5d620f64f280777445740e61fe701025087ec8b57f45c791888b` |
| `cpufeatures` | 0.3.0 | MIT OR Apache-2.0 | `8b2a41393f66f16b0823bb79094d54ac5fbd34ab292ddafb9a0456ac9f87d201` |
| `displaydoc` | 0.2.7 | MIT OR Apache-2.0 | `c6232dd377dcc64799954cbd3a9bb882e9cdc1308ccd87b1c098f1fb2eaf82a8` |
| `encoding_rs` | 0.8.35 | (Apache-2.0 OR MIT) AND BSD-3-Clause | `75030f3c4f45dafd7586dd6780965a8c7e8e285a5ecb86713e63a79c5b2766f3` |
| `equivalent` | 1.0.2 | Apache-2.0 OR MIT | `877a4ace8713b0bcf2a4e7eec82529c029f1d0619886d18145fea96c3ffe5c0f` |
| `errno` | 0.3.14 | MIT OR Apache-2.0 | `39cab71617ae0d63f51a36d69f866391735b51691dbda63cf6f96d042b63efeb` |
| `fastrand` | 2.5.0 | Apache-2.0 OR MIT | `da7c62ceae207dd37ea5b845da6a0696c799f85e97da1ab5b7910be3c1c80223` |
| `find-msvc-tools` | 0.1.9 | MIT OR Apache-2.0 | `5baebc0774151f905a1a2cc41989300b1e6fbb29aff0ceffa1064fdd3088d582` |
| `fnv` | 1.0.7 | Apache-2.0 / MIT | `3f9eec918d3f24069decb9af1554cad7c880e2da24a9afd88aca000531ab82c1` |
| `foreign-types` | 0.3.2 | MIT/Apache-2.0 | `f6f339eb8adc052cd2ca78910fda869aefa38d22d5cb648e6485e4d3fc06f3b1` |
| `foreign-types-shared` | 0.1.1 | MIT/Apache-2.0 | `00b0228411908ca8685dba7fc2cdd70ec9990a6e753e89b6ac91a84c40fbaf4b` |
| `form_urlencoded` | 1.2.2 | MIT OR Apache-2.0 | `cb4cb245038516f5f85277875cdaa4f7d2c9a0fa0468de06ed190163b1581fcf` |
| `futures` | 0.3.33 | MIT OR Apache-2.0 | `a88cf1f829d945f548cf8fec32c61b1f202b6d93b45848602fc02af4b12ad218` |
| `futures-channel` | 0.3.33 | MIT OR Apache-2.0 | `262590f4fe6afeb0bc83be1daa64e52657fe185690a958af7f3ad0e92085c5ae` |
| `futures-core` | 0.3.33 | MIT OR Apache-2.0 | `2cd50c473c80f6d7c3670a752354b8e569b1a7cbfdc0419ec88e5edad85e0dc7` |
| `futures-executor` | 0.3.33 | MIT OR Apache-2.0 | `6754879cc9f2c66f88c6e5c35344bb0bdb0708b0352b1201815667c7eabc7458` |
| `futures-io` | 0.3.33 | MIT OR Apache-2.0 | `4577ecaa3c4f96589d473f679a71b596316f6641bc350038b962a5daf0085d7a` |
| `futures-macro` | 0.3.33 | MIT OR Apache-2.0 | `2d6d3cde68c518367be28956066ddfef33813991b77a55005a69dae04bf3b10b` |
| `futures-sink` | 0.3.33 | MIT OR Apache-2.0 | `e34418ac499d6305c2fb5ad0ed2f6ac998c5f8ca209b4510f7f94242c647e307` |
| `futures-task` | 0.3.33 | MIT OR Apache-2.0 | `b231ed28831efb4a61a08580c4bc233ec56bc009f4cd8f52da2c3cb97df0c109` |
| `futures-util` | 0.3.33 | MIT OR Apache-2.0 | `a77a90a256fce34da66415271e30f94ee91c57b04b8a2c042d9cf3220179deaa` |
| `getrandom` | 0.2.17 | MIT OR Apache-2.0 | `ff2abc00be7fca6ebc474524697ae276ad847ad0a6b3faa4bcb027e9a4614ad0` |
| `getrandom` | 0.4.3 | MIT OR Apache-2.0 | `300e883d756b2e4ec94e02791f39b04b522276138852cfc41d9fb7e904106099` |
| `h2` | 0.4.15 | MIT | `6cb093c84e8bd9b188d4c4a8cb6579fc016968d14c99882163cd3ff402a4f155` |
| `hashbrown` | 0.17.1 | MIT OR Apache-2.0 | `ed5909b6e89a2db4456e54cd5f673791d7eca6732202bbf2a9cc504fe2f9b84a` |
| `http` | 1.5.0 | MIT OR Apache-2.0 | `918d3568bebf352712bc2ef3d46a8bcf1a75b373be6539de198e9105cbbf9ce0` |
| `http-body` | 1.1.0 | MIT | `ca2a8f2913ee65f60facd6a5905613afaa448497a0230cc41ce022d93290bc2c` |
| `http-body-util` | 0.1.4 | MIT | `e9f41fd6a08e4d4ec69df65976da761afd5ad5e58a9d4acb46bd1c953a9e3ff2` |
| `httparse` | 1.10.1 | MIT OR Apache-2.0 | `6dbf3de79e51f3d586ab4cb9d5c3e2c14aa28ed23d180cf89b4df0454a69cc87` |
| `httpdate` | 1.0.3 | MIT OR Apache-2.0 | `df3b46402a9d5adb4c86a0cf463f42e19994e3ee891101b1841f30a545cb49a9` |
| `hyper` | 1.11.0 | MIT | `d22053281f852e11534f5198498373cbb59295120a20771d90f7ed1897490a72` |
| `hyper-rustls` | 0.27.9 | Apache-2.0 OR ISC OR MIT | `33ca68d021ef39cf6463ab54c1d0f5daf03377b70561305bb89a8f83aab66e0f` |
| `hyper-tls` | 0.6.0 | MIT/Apache-2.0 | `70206fc6890eaca9fde8a0bf71caa2ddfc9fe045ac9e5c70df101a7dbde866e0` |
| `hyper-util` | 0.1.20 | MIT | `96547c2556ec9d12fb1578c4eaf448b04993e7fb79cbaad930a656880a6bdfa0` |
| `icu_collections` | 2.2.0 | Unicode-3.0 | `2984d1cd16c883d7935b9e07e44071dca8d917fd52ecc02c04d5fa0b5a3f191c` |
| `icu_locale_core` | 2.2.0 | Unicode-3.0 | `92219b62b3e2b4d88ac5119f8904c10f8f61bf7e95b640d25ba3075e6cac2c29` |
| `icu_normalizer` | 2.2.0 | Unicode-3.0 | `c56e5ee99d6e3d33bd91c5d85458b6005a22140021cc324cea84dd0e72cff3b4` |
| `icu_normalizer_data` | 2.2.0 | Unicode-3.0 | `da3be0ae77ea334f4da67c12f149704f19f81d1adf7c51cf482943e84a2bad38` |
| `icu_properties` | 2.2.0 | Unicode-3.0 | `bee3b67d0ea5c2cca5003417989af8996f8604e34fb9ddf96208a033901e70de` |
| `icu_properties_data` | 2.2.0 | Unicode-3.0 | `8e2bbb201e0c04f7b4b3e14382af113e17ba4f63e2c9d2ee626b720cbce54a14` |
| `icu_provider` | 2.2.0 | Unicode-3.0 | `139c4cf31c8b5f33d7e199446eff9c1e02decfc2f0eec2c8d71f65befa45b421` |
| `idna` | 1.1.0 | MIT OR Apache-2.0 | `3b0875f23caa03898994f6ddc501886a45c7d3d62d04d2d90788d47be1b1e4de` |
| `idna_adapter` | 1.2.2 | Apache-2.0 OR MIT | `cb68373c0d6620ef8105e855e7745e18b0d00d3bdb07fb532e434244cdb9a714` |
| `indexmap` | 2.14.0 | Apache-2.0 OR MIT | `d466e9454f08e4a911e14806c24e16fba1b4c121d1ea474396f396069cf949d9` |
| `ipnet` | 2.12.1 | MIT OR Apache-2.0 | `6a756c3fac73139e83f14c2d742155dd2b78d3ee56597b419a0579b7bdd6dd78` |
| `itoa` | 1.0.18 | MIT OR Apache-2.0 | `8f42a60cbdf9a97f5d2305f08a87dc4e09308d1276d28c869c684d7777685682` |
| `js-sys` | 0.3.103 | MIT OR Apache-2.0 | `53b44bfcdb3f8d5837a46dae1ca9660a837176eee74a28b229bc626816589102` |
| `lazy_static` | 1.5.0 | MIT OR Apache-2.0 | `bbd2bcb4c963f2ddae06a2efc7e9f3591312473c50c6685e1f298068316e66fe` |
| `libc` | 0.2.189 | MIT OR Apache-2.0 | `3eaf3ede3fee6db1a4c2ee091bf8a8b4dccdc6d17f656fb07896ee72867612f2` |
| `linux-raw-sys` | 0.12.1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | `32a66949e030da00e8c7d4434b251670a91556f4144941d37452769c25d58a53` |
| `litemap` | 0.8.2 | Unicode-3.0 | `92daf443525c4cce67b150400bc2316076100ce0b3686209eb8cf3c31612e6f0` |
| `log` | 0.4.33 | MIT OR Apache-2.0 | `0ceec5bc11778974d1bcb055b18002eba7f4b3518b6a0081b3af5f21666da9ad` |
| `lru-slab` | 0.1.2 | MIT OR Apache-2.0 OR Zlib | `112b39cec0b298b6c1999fee3e31427f74f676e4cb9879ed1a121b43661a4154` |
| `matchers` | 0.2.0 | MIT | `d1525a2a28c7f4fa0fc98bb91ae755d1e2d1505079e05539e35bc876b5d65ae9` |
| `matchit` | 0.7.3 | MIT AND BSD-3-Clause | `0e7465ac9959cc2b1404e8e2367b43684a6d13790fe23056cc8c6c5a6b7bcb94` |
| `memchr` | 2.8.3 | Unlicense OR MIT | `cf8baf1c55e62ffcace7a9f06f4bd9cd3f0c4beb022d3b367256b91b87513d98` |
| `mime` | 0.3.17 | MIT OR Apache-2.0 | `6877bb514081ee2a7ff5ef9de3281f14a4dd4bceac4c09388074a6b5df8a139a` |
| `mio` | 1.2.2 | MIT | `30d65c71f1ce40ab09135ce117d742b9f8a19ff91a41a8b57ed50bc2de59c427` |
| `native-tls` | 0.2.18 | MIT OR Apache-2.0 | `465500e14ea162429d264d44189adc38b199b62b1c21eea9f69e4b73cb03bbf2` |
| `nu-ansi-term` | 0.50.3 | MIT | `7957b9740744892f114936ab4a57b3f487491bbeafaf8083688b16841a4240e5` |
| `once_cell` | 1.21.4 | MIT OR Apache-2.0 | `9f7c3e4beb33f85d45ae3e3a1792185706c8e16d043238c593331cc7cd313b50` |
| `openssl` | 0.10.81 | Apache-2.0 | `77823a27f0babb03091cb9ed9ef80af3b39dbc82f97e8fa530374b7dafd87a45` |
| `openssl-macros` | 0.1.1 | MIT/Apache-2.0 | `a948666b637a0f465e8564c73e89d4dde00d72d4d473cc972f390fc3dcee7d9c` |
| `openssl-probe` | 0.2.1 | MIT OR Apache-2.0 | `7c87def4c32ab89d880effc9e097653c8da5d6ef28e6b539d313baaacfbafcbe` |
| `openssl-sys` | 0.9.117 | MIT | `b47e7e6bb2c38cd930d25a23b40fa52e068c10e85f3e03a7f5ba5aaca5713695` |
| `percent-encoding` | 2.3.2 | MIT OR Apache-2.0 | `9b4f627cb1b25917193a259e49bdad08f671f8d9708acfd5fe0a8c1455d87220` |
| `pin-project` | 1.1.13 | Apache-2.0 OR MIT | `2466b2336ed02bcdca6b294417127b90ec92038d1d5c4fbeac971a922e0e0924` |
| `pin-project-internal` | 1.1.13 | Apache-2.0 OR MIT | `c96395f0a926bc13b1c17622aaddda1ecb55d49c8f1bf9777e4d877800a43f8b` |
| `pin-project-lite` | 0.2.17 | Apache-2.0 OR MIT | `a89322df9ebe1c1578d689c92318e070967d1042b512afbe49518723f4e6d5cd` |
| `pkg-config` | 0.3.33 | MIT OR Apache-2.0 | `19f132c84eca552bf34cab8ec81f1c1dcc229b811638f9d283dceabe58c5569e` |
| `potential_utf` | 0.1.5 | Unicode-3.0 | `0103b1cef7ec0cf76490e969665504990193874ea05c85ff9bab8b911d0a0564` |
| `proc-macro2` | 1.0.107 | MIT OR Apache-2.0 | `985e7ec9bb745e6ce6535b544d84d6cd6f7ad8bd711c398938ae983b91a766d9` |
| `quinn` | 0.11.11 | MIT OR Apache-2.0 | `0c1a41e437b6bbd489372cd4971de128e85c855f56c57f283d20ff016cf7c0a8` |
| `quinn-proto` | 0.11.16 | MIT OR Apache-2.0 | `2f4bfc015262b9df63c8845072ce59068853ff5872180c2ce2f13038b970e560` |
| `quinn-udp` | 0.5.15 | MIT OR Apache-2.0 | `35a133f956daabe89a61a685c2649f13d82d5aa4bd5d12d1277e1072a21c0694` |
| `quote` | 1.0.47 | MIT OR Apache-2.0 | `1fbf4db142a473a8d80c26bbf18454ed458bf8d26c8219c331daecfdbd079001` |
| `r-efi` | 6.0.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later | `f8dcc9c7d52a811697d2151c701e0d08956f92b0e24136cf4cf27b57a6a0d9bf` |
| `rand` | 0.10.2 | MIT OR Apache-2.0 | `c7f5fa3a058cd35567ef9bfa5e75732bee0f9e4c55fa90477bef2dfcdbc4be80` |
| `rand_core` | 0.10.1 | MIT OR Apache-2.0 | `63b8176103e19a2643978565ca18b50549f6101881c443590420e4dc998a3c69` |
| `rand_pcg` | 0.10.2 | MIT OR Apache-2.0 | `caa0f4137e1c0a72f4c651489402276c8e8e1cf081f3b0ba156d2cbeef09e86a` |
| `regex-automata` | 0.4.16 | MIT OR Apache-2.0 | `8fcfdb36bda0c880c5931cdc7a2bcdc8ba4556847b9d912bca70bc94708711ad` |
| `regex-syntax` | 0.8.11 | MIT OR Apache-2.0 | `d6f6ff9a378485b298a5286656da665ba74413d36db0979633275d2e708145d4` |
| `reqwest` | 0.12.28 | MIT OR Apache-2.0 | `eddd3ca559203180a307f12d114c268abf583f59b03cb906fd0b3ff8646c1147` |
| `ring` | 0.17.14 | Apache-2.0 AND ISC | `a4689e6c2294d81e88dc6261c768b63bc4fcdb852be6d1352498b114f61383b7` |
| `rustc-hash` | 2.1.3 | Apache-2.0 OR MIT | `6b1e7f9a428571be2dc5bc0505c13fb6bf936822b894ec87abf8a08a4e51742d` |
| `rustix` | 1.1.4 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | `b6fe4565b9518b83ef4f91bb47ce29620ca828bd32cb7e408f0062e9930ba190` |
| `rustls` | 0.23.43 | Apache-2.0 OR ISC OR MIT | `0283386ce02abc0151e1761d08802dfe86c173b0b494af5cbc086574e453da06` |
| `rustls-pki-types` | 1.15.1 | MIT OR Apache-2.0 | `2f4925028c7eb5d1fcdaf196971378ed9d2c1c4efc7dc5d011256f76c99c0a96` |
| `rustls-webpki` | 0.103.13 | ISC | `61c429a8649f110dddef65e2a5ad240f747e85f7758a6bccc7e5777bd33f756e` |
| `rustversion` | 1.0.23 | MIT OR Apache-2.0 | `cf54715a573b99ac80df0bc206da022bcd442c974952c7b9720069370852e21f` |
| `ryu` | 1.0.23 | Apache-2.0 OR BSL-1.0 | `9774ba4a74de5f7b1c1451ed6cd5285a32eddb5cccb8cc655a4e50009e06477f` |
| `schannel` | 0.1.29 | MIT | `91c1b7e4904c873ef0710c1f407dde2e6287de2bebc1bbbf7d430bb7cbffd939` |
| `security-framework` | 3.7.0 | MIT OR Apache-2.0 | `b7f4bc775c73d9a02cde8bf7b2ec4c9d12743edf609006c7facc23998404cd1d` |
| `security-framework-sys` | 2.17.0 | MIT OR Apache-2.0 | `6ce2691df843ecc5d231c0b14ece2acc3efb62c0a398c7e1d875f3983ce020e3` |
| `serde` | 1.0.229 | MIT OR Apache-2.0 | `4148590afebada386688f18773da617792bf2ef03ffc1e4cbd2b1d45b023e0ba` |
| `serde_core` | 1.0.229 | MIT OR Apache-2.0 | `67dca2c9c51e58a4791a4b1ed58308b39c64224d349a935ab5039aa360942a48` |
| `serde_derive` | 1.0.229 | MIT OR Apache-2.0 | `e7a5d71263a5a7d47b41f6b3f06ba276f10cc18b0931f1799f710578e2309348` |
| `serde_json` | 1.0.151 | MIT OR Apache-2.0 | `c841b55ecdae098c80dcae9cf767f6f8a0c2cdb3416bbef72181df4d0fe73f14` |
| `serde_path_to_error` | 0.1.20 | MIT OR Apache-2.0 | `10a9ff822e371bb5403e391ecd83e182e0e77ba7f6fe0160b795797109d1b457` |
| `serde_spanned` | 0.6.9 | MIT OR Apache-2.0 | `bf41e0cfaf7226dca15e8197172c295a782857fcb97fad1808a166870dee75a3` |
| `serde_urlencoded` | 0.7.1 | MIT/Apache-2.0 | `d3491c14715ca2294c4d6a88f15e84739788c1d030eed8c110436aafdaa2f3fd` |
| `sharded-slab` | 0.1.7 | MIT | `f40ca3c46823713e0d4209592e8d6e826aa57e928f09752619fc696c499637f6` |
| `shlex` | 2.0.1 | MIT OR Apache-2.0 | `f8fadd59c855ef2080decdef8ff161eb6661b86933c9d82e5ba29dc602a55aba` |
| `signal-hook-registry` | 1.4.8 | MIT OR Apache-2.0 | `c4db69cba1110affc0e9f7bcd48bbf87b3f4fc7c61fc9155afd4c469eb3d6c1b` |
| `slab` | 0.4.12 | MIT | `0c790de23124f9ab44544d7ac05d60440adc586479ce501c1d6d7da3cd8c9cf5` |
| `smallvec` | 1.15.2 | MIT OR Apache-2.0 | `8ed6a63f02c8539c91a8685a86f4099661ba3da017932f6ebbea6de3f0fa7c90` |
| `socket2` | 0.6.5 | MIT OR Apache-2.0 | `c3d1e2c7f27f8d4cb10542a02c49005dbd6e93095799d6f3be745fae9f8fedd4` |
| `stable_deref_trait` | 1.2.1 | MIT OR Apache-2.0 | `6ce2be8dc25455e1f91df71bfa12ad37d7af1092ae736f3a6cd0e37bc7810596` |
| `subtle` | 2.6.1 | BSD-3-Clause | `13c2bddecc57b384dee18652358fb23172facb8a2c51ccc10d74c157bdea3292` |
| `syn` | 2.0.119 | MIT OR Apache-2.0 | `872831b642d1a07999a962a351ed35b955ea2cfc8f3862091e2a240a84f17297` |
| `syn` | 3.0.3 | MIT OR Apache-2.0 | `53e9bae58849f64dfa4f5d5ae372c8341f7305f82a3868709269343628b659a3` |
| `sync_wrapper` | 1.0.2 | Apache-2.0 | `0bf256ce5efdfa370213c1dabab5935a12e49f2c58d15e9eac2870d3b4f27263` |
| `synstructure` | 0.13.2 | MIT | `728a70f3dbaf5bab7f0c4b1ac8d7ae5ea60a4b5549c8a5914361c99147a709d2` |
| `system-configuration` | 0.7.0 | MIT OR Apache-2.0 | `a13f3d0daba03132c0aa9767f98351b3488edc2c100cda2d2ec2b04f3d8d3c8b` |
| `system-configuration-sys` | 0.6.0 | MIT OR Apache-2.0 | `8e1d1b10ced5ca923a1fcb8d03e96b8d3268065d724548c0211415ff6ac6bac4` |
| `tempfile` | 3.27.0 | MIT OR Apache-2.0 | `32497e9a4c7b38532efcdebeef879707aa9f794296a4f0244f6f69e9bc8574bd` |
| `thiserror` | 2.0.19 | MIT OR Apache-2.0 | `09a43598840e33d5b0331f38c5e30d13bb11c11210a4b58f0d9b18a5a5eefcd9` |
| `thiserror-impl` | 2.0.19 | MIT OR Apache-2.0 | `43cbfe0cf76104d42a574802844187e84a305e531ed54455f11fbde0f10541cd` |
| `thread_local` | 1.1.10 | MIT OR Apache-2.0 | `1ad99c4c6d32803332c548b1af0540b357b3f5fc0be8f6c6bfe8b2e6ae784070` |
| `tinystr` | 0.8.3 | Unicode-3.0 | `c8323304221c2a851516f22236c5722a72eaa19749016521d6dff0824447d96d` |
| `tinyvec` | 1.12.0 | Zlib OR Apache-2.0 OR MIT | `bb4ebadaa0af04fab11ae01eb5f9fdb5f9c5b875506e210e71c07873528baa7f` |
| `tinyvec_macros` | 0.1.1 | MIT OR Apache-2.0 OR Zlib | `1f3ccbac311fea05f86f61904b462b55fb3df8837a366dfc601a0161d0532f20` |
| `tokio` | 1.53.1 | MIT | `202caea871b69668250d242070849eb495be178ed697a3e98aebce5bc81a0bed` |
| `tokio-macros` | 2.7.2 | MIT | `78773a2a397f451582ce068015985c33193cf6dea8b74d2a639fe457b2f07b0e` |
| `tokio-native-tls` | 0.3.1 | MIT | `bbae76ab933c85776efabc971569dd6119c580d8f5d448769dec1764bf796ef2` |
| `tokio-rustls` | 0.26.4 | MIT OR Apache-2.0 | `1729aa945f29d91ba541258c8df89027d5792d85a8841fb65e8bf0f4ede4ef61` |
| `tokio-util` | 0.7.19 | MIT | `494815d09bf52b5548659851081238f0ca39ff638363907596da739561c62c52` |
| `toml` | 0.8.23 | MIT OR Apache-2.0 | `dc1beb996b9d83529a9e75c17a1686767d148d70663143c7854d8b4a09ced362` |
| `toml_datetime` | 0.6.11 | MIT OR Apache-2.0 | `22cddaf88f4fbc13c51aebbf5f8eceb5c7c5a9da2ac40a13519eb5b0a0e8f11c` |
| `toml_edit` | 0.22.27 | MIT OR Apache-2.0 | `41fe8c660ae4257887cf66394862d21dbca4a6ddd26f04a3560410406a2f819a` |
| `toml_write` | 0.1.2 | MIT OR Apache-2.0 | `5d99f8c9a7727884afe522e9bd5edbfc91a3312b36a77b5fb8926e4c31a41801` |
| `tower` | 0.5.3 | MIT | `ebe5ef63511595f1344e2d5cfa636d973292adc0eec1f0ad45fae9f0851ab1d4` |
| `tower-http` | 0.6.11 | MIT | `4cfcf7e2740e6fc6d4d688b4ef00650406bb94adf4731e43c096c3a19fe40840` |
| `tower-layer` | 0.3.3 | MIT | `121c2a6cda46980bb0fcd1647ffaf6cd3fc79a013de288782836f6df9c48780e` |
| `tower-service` | 0.3.3 | MIT | `8df9b6e13f2d32c91b9bd719c00d1958837bc7dec474d94952798cc8e69eeec3` |
| `tracing` | 0.1.44 | MIT | `63e71662fa4b2a2c3a26f570f037eb95bb1f85397f3cd8076caed2f026a6d100` |
| `tracing-attributes` | 0.1.31 | MIT | `7490cfa5ec963746568740651ac6781f701c9c5ea257c58e057f3ba8cf69e8da` |
| `tracing-core` | 0.1.36 | MIT | `db97caf9d906fbde555dd62fa95ddba9eecfd14cb388e4f491a66d74cd5fb79a` |
| `tracing-log` | 0.2.0 | MIT | `ee855f1f400bd0e5c02d150ae5de3840039a3f54b025156404e34c23c03f47c3` |
| `tracing-subscriber` | 0.3.23 | MIT | `cb7f578e5945fb242538965c2d0b04418d38ec25c79d160cd279bf0731c8d319` |
| `try-lock` | 0.2.5 | MIT | `e421abadd41a4225275504ea4d6566923418b7f05506fbc9c0fe86ba7396114b` |
| `unicode-ident` | 1.0.24 | (MIT OR Apache-2.0) AND Unicode-3.0 | `e6e4313cd5fcd3dad5cafa179702e2b244f760991f45397d14d4ebf38247da75` |
| `untrusted` | 0.9.0 | ISC | `8ecb6da28b8a351d773b68d5825ac39017e680750f980f3a1a85cd8dd28a47c1` |
| `url` | 2.5.8 | MIT OR Apache-2.0 | `ff67a8a4397373c3ef660812acab3268222035010ab8680ec4215f38ba3d0eed` |
| `utf8_iter` | 1.0.4 | Apache-2.0 OR MIT | `b6c140620e7ffbb22c2dee59cafe6084a59b5ffc27a8859a5f0d494b5d52b6be` |
| `valuable` | 0.1.1 | MIT | `ba73ea9cf16a25df0c8caa16c51acb937d5712a8429db78a3ee29d5dcacd3a65` |
| `vcpkg` | 0.2.15 | MIT/Apache-2.0 | `accd4ea62f7bb7a82fe23066fb0957d48ef677f6eeb8215f372f52e48bb32426` |
| `want` | 0.3.1 | MIT | `bfa7760aed19e106de2c7c0b581b509f2f25d3dacaf737cb82ac61bc6d760b0e` |
| `wasi` | 0.11.1+wasi-snapshot-preview1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | `ccf3ec651a847eb01de73ccad15eb7d99f80485de043efb2f370cd654f4ea44b` |
| `wasm-bindgen` | 0.2.126 | MIT OR Apache-2.0 | `4b067c0c11094aef6b7a801c1e34a26affafdf3d051dba08456b868789aaf9a4` |
| `wasm-bindgen-futures` | 0.4.76 | MIT OR Apache-2.0 | `c62df1340f32221cb9c54d6a27b030e3dba64361d4a95bed55f9aacb44da291d` |
| `wasm-bindgen-macro` | 0.2.126 | MIT OR Apache-2.0 | `167ce5e579f6bcf889c4f7175a8a5a585de84e8ff93976ce393efa5f2837aab1` |
| `wasm-bindgen-macro-support` | 0.2.126 | MIT OR Apache-2.0 | `f3997c7839262f4ef12cf90b818d6340c18e80f263f1a94bf157d0ec4420380e` |
| `wasm-bindgen-shared` | 0.2.126 | MIT OR Apache-2.0 | `dc1b4cb0cc549fcf58d7dfc081778139b3d283a081644e833e84682ad71cea24` |
| `wasm-streams` | 0.4.2 | MIT OR Apache-2.0 | `15053d8d85c7eccdbefef60f06769760a563c7f0a9d6902a13d35c7800b0ad65` |
| `web-sys` | 0.3.103 | MIT OR Apache-2.0 | `8622dcb61c0bcc9fffa6938bed81210af2da9a7e4a1a834b2e37a59b6dfb6141` |
| `web-time` | 1.1.0 | MIT OR Apache-2.0 | `5a6580f308b1fad9207618087a65c04e7a10bc77e02c8e84e9b00dd4b12fa0bb` |
| `webpki-roots` | 1.0.9 | CDLA-Permissive-2.0 | `7dcd9d09a39985f5344844e66b0c530a33843579125f23e21e9f0f220850f22a` |
| `windows-link` | 0.2.1 | MIT OR Apache-2.0 | `f0805222e57f7521d6a62e36fa9163bc891acd422f971defe97d64e70d0a4fe5` |
| `windows-registry` | 0.6.1 | MIT OR Apache-2.0 | `02752bf7fbdcce7f2a27a742f798510f3e5ad88dbe84871e5168e2120c3d5720` |
| `windows-result` | 0.4.1 | MIT OR Apache-2.0 | `7781fa89eaf60850ac3d2da7af8e5242a5ea78d1a11c49bf2910bb5a73853eb5` |
| `windows-strings` | 0.5.1 | MIT OR Apache-2.0 | `7837d08f69c77cf6b07689544538e017c1bfcf57e34b4c0ff58e6c2cd3b37091` |
| `windows-sys` | 0.52.0 | MIT OR Apache-2.0 | `282be5f36a8ce781fad8c8ae18fa3f9beff57ec1b52cb3de0789201425d9a33d` |
| `windows-sys` | 0.61.2 | MIT OR Apache-2.0 | `ae137229bcbd6cdf0f7b80a31df61766145077ddf49416a728b02cb3921ff3fc` |
| `windows-targets` | 0.52.6 | MIT OR Apache-2.0 | `9b724f72796e036ab90c1021d4780d4d3d648aca59e491e6b98e725b84e99973` |
| `windows_aarch64_gnullvm` | 0.52.6 | MIT OR Apache-2.0 | `32a4622180e7a0ec044bb555404c800bc9fd9ec262ec147edd5989ccd0c02cd3` |
| `windows_aarch64_msvc` | 0.52.6 | MIT OR Apache-2.0 | `09ec2a7bb152e2252b53fa7803150007879548bc709c039df7627cabbd05d469` |
| `windows_i686_gnu` | 0.52.6 | MIT OR Apache-2.0 | `8e9b5ad5ab802e97eb8e295ac6720e509ee4c243f69d781394014ebfe8bbfa0b` |
| `windows_i686_gnullvm` | 0.52.6 | MIT OR Apache-2.0 | `0eee52d38c090b3caa76c563b86c3a4bd71ef1a819287c19d586d7334ae8ed66` |
| `windows_i686_msvc` | 0.52.6 | MIT OR Apache-2.0 | `240948bc05c5e7c6dabba28bf89d89ffce3e303022809e73deaefe4f6ec56c66` |
| `windows_x86_64_gnu` | 0.52.6 | MIT OR Apache-2.0 | `147a5c80aabfbf0c7d901cb5895d1de30ef2907eb21fbbab29ca94c5b08b1a78` |
| `windows_x86_64_gnullvm` | 0.52.6 | MIT OR Apache-2.0 | `24d5b23dc417412679681396f2b49f3de8c1473deb516bd34410872eff51ed0d` |
| `windows_x86_64_msvc` | 0.52.6 | MIT OR Apache-2.0 | `589f6da84c646204747d1270a2a5661ea66ed1cced2631d546fdfb155959f9ec` |
| `winnow` | 0.7.15 | MIT | `df79d97927682d2fd8adb29682d1140b343be4ac0f08fd68b7765d9c059d3945` |
| `writeable` | 0.6.3 | Unicode-3.0 | `1ffae5123b2d3fc086436f8834ae3ab053a283cfac8fe0a0b8eaae044768a4c4` |
| `yoke` | 0.8.3 | Unicode-3.0 | `709fe23a0424b6a435d82152b1bd3fdfb0833487d5fa90d05d42762a9891fef5` |
| `yoke-derive` | 0.8.2 | Unicode-3.0 | `de844c262c8848816172cef550288e7dc6c7b7814b4ee56b3e1553f275f1858e` |
| `zerofrom` | 0.1.8 | Unicode-3.0 | `0ec05a11813ea801ff6d75110ad09cd0824ddba17dfe17128ea0d5f68e6c5272` |
| `zerofrom-derive` | 0.1.7 | Unicode-3.0 | `11532158c46691caf0f2593ea8358fed6bbf68a0315e80aae9bd41fbade684a1` |
| `zeroize` | 1.9.0 | Apache-2.0 OR MIT | `e13c156562582aa81c60cb29407084cdb54c4164760106ab78e6c5b0858cf64e` |
| `zerotrie` | 0.2.4 | Unicode-3.0 | `0f9152d31db0792fa83f70fb2f83148effb5c1f5b8c7686c3459e361d9bc20bf` |
| `zerovec` | 0.11.6 | Unicode-3.0 | `90f911cbc359ab6af17377d242225f4d75119aec87ea711a880987b18cd7b239` |
| `zerovec-derive` | 0.11.3 | Unicode-3.0 | `625dc425cab0dca6dc3c3319506e6593dcb08a9f387ea3b284dbd52a92c40555` |
| `zmij` | 1.0.23 | MIT | `29666d0abbfad1e3dc4dcf6144730dd3a3ab225bbbdac83319345b1b44ccfc1b` |

## `micro-agent`

- Pinned commit: `342c524fca7bfaf9fa2ade3d666f70b377359ccf`
- `Cargo.lock` SHA-256: `435530968412a1416478a42197b4b8a2510a213eedafca97533b15d780d89f35`
- Packages: 227 total (226 crates.io registry packages plus the workspace package `ma`)
- Registry packages with a declared license: 226 of 226

| Package | Version | Declared license | Cargo.lock checksum |
| --- | --- | --- | --- |
| `android_system_properties` | 0.1.6 | MIT OR Apache-2.0 | `ae221649c9976a6f6c56ae1facf410f3ddb33cc661c4b7b61020a912d4237fbc` |
| `anstream` | 1.0.0 | MIT OR Apache-2.0 | `824a212faf96e9acacdbd09febd34438f8f711fb84e09a8916013cd7815ca28d` |
| `anstyle` | 1.0.14 | MIT OR Apache-2.0 | `940b3a0ca603d1eade50a4846a2afffd5ef57a9feac2c0e2ec2e14f9ead76000` |
| `anstyle-parse` | 1.0.0 | MIT OR Apache-2.0 | `52ce7f38b242319f7cabaa6813055467063ecdc9d355bbb4ce0c68908cd8130e` |
| `anstyle-query` | 1.1.5 | MIT OR Apache-2.0 | `40c48f72fd53cd289104fc64099abca73db4166ad86ea0b4341abe65af83dadc` |
| `anstyle-wincon` | 3.0.11 | MIT OR Apache-2.0 | `291e6a250ff86cd4a820112fb8898808a366d8f9f58ce16d1f538353ad55747d` |
| `anyhow` | 1.0.104 | MIT OR Apache-2.0 | `330a5ed07fa54e4702c9d6c4174f74427fc0ef6e214bbd677ae50a5099946470` |
| `async-trait` | 0.1.92 | MIT OR Apache-2.0 | `82f6aeea286b8eb4dd3431a1be1b59d290ace00f5bfd8e2a159bc2a05e2c1667` |
| `atomic-waker` | 1.1.2 | Apache-2.0 OR MIT | `1505bd5d3d116872e7271a6d4e16d81d0c8570876c8de68093a09ac269d8aac0` |
| `autocfg` | 1.5.1 | Apache-2.0 OR MIT | `f2032f911046de80f0a198e0901378627c33f59ea0ac00e363d481118bd70a53` |
| `aws-lc-rs` | 1.18.0 | ISC AND (Apache-2.0 OR ISC) | `ce2b2dcc879c3bae0d371e77c99f2238400ef24ec001394befa67b6e543add9e` |
| `aws-lc-sys` | 0.44.0 | ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND (Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0) | `f09fae7be8bb3174e05c6afdb34199e6dc0c7c04ba9fa237b1967adfbde27483` |
| `base64` | 0.22.1 | MIT OR Apache-2.0 | `72b3254f16251a8381aa12e40e3c4d2f0199f8c6508fbecb9d91f575e0fbb8c6` |
| `base64` | 0.23.1 | MIT OR Apache-2.0 | `ac07cdecf99051d9a5238b80f35af32cdeba5b336e55d957b318b50137e18da5` |
| `bitflags` | 2.13.1 | MIT OR Apache-2.0 | `b588b76d00fde79687d7646a9b5bdf3cc0f655e0bbd080335a95d7e96f3587da` |
| `bumpalo` | 3.20.3 | MIT OR Apache-2.0 | `72f5acc6cb2ba439de613abc23857ec3d78374d8ed5ac84e9d11336e87da8649` |
| `bytes` | 1.12.1 | MIT | `fc652a48c352aef3ea3aed32080501cf3ef6ed5da78602a020c991775b0aff04` |
| `cc` | 1.4.3 | MIT OR Apache-2.0 | `509591b7bcd67f4ef775afad7662703b4935daaa6ec0e5605cfb1090b32a2b6d` |
| `cfg-if` | 1.0.4 | MIT OR Apache-2.0 | `9330f8b2ff13f34540b44e946ef35111825727b38d33286ef986142615121801` |
| `cfg_aliases` | 0.2.2 | MIT | `f079e83a288787bcd14a6aea84cee5c87a67c5a3e660c30f557a3d24761b3527` |
| `chacha20` | 0.10.1 | MIT OR Apache-2.0 | `d524456ba66e72eb8b115ff89e01e497f8e6d11d78b70b1aa13c0fbd97540a81` |
| `chrono` | 0.4.45 | MIT OR Apache-2.0 | `1aa79e62e7697b8e29b513a68abacf485adcd1fe8284a4316c5ae868e6633327` |
| `clap` | 4.6.6 | MIT OR Apache-2.0 | `473c7e07f409a8d772161724aa8db6a765a2532a70f9667eeb7b49d3d02fbdca` |
| `clap_builder` | 4.6.6 | MIT OR Apache-2.0 | `7b48fea5a88e9ae728a2dcbedbfc0e730f7d60da42e1cb049a83c9fb8b789889` |
| `clap_derive` | 4.6.4 | MIT OR Apache-2.0 | `d012d2b9d65aca7f18f4d9878a045bc17899bba951561ba5ec3c2ba1eed9a061` |
| `clap_lex` | 1.1.0 | MIT OR Apache-2.0 | `c8d4a3bb8b1e0c1050499d1815f5ab16d04f0959b233085fb31653fbfc9d98f9` |
| `cmake` | 0.1.58 | MIT OR Apache-2.0 | `c0f78a02292a74a88ac736019ab962ece0bc380e3f977bf72e376c5d78ff0678` |
| `colorchoice` | 1.0.5 | MIT OR Apache-2.0 | `1d07550c9036bf2ae0c684c4297d503f838287c83c53686d05370d0e139ae570` |
| `combine` | 4.6.7 | MIT | `ba5a308b75df32fe02788e748662718f03fde005016435c444eea572398219fd` |
| `core-foundation` | 0.10.1 | MIT OR Apache-2.0 | `b2a6cd9ae233e7f62ba4e9353e81a88df7fc8a5987b8d445b4d90c879bd156f6` |
| `core-foundation-sys` | 0.8.7 | MIT OR Apache-2.0 | `773648b94d0e5d620f64f280777445740e61fe701025087ec8b57f45c791888b` |
| `cpufeatures` | 0.3.0 | MIT OR Apache-2.0 | `8b2a41393f66f16b0823bb79094d54ac5fbd34ab292ddafb9a0456ac9f87d201` |
| `displaydoc` | 0.2.7 | MIT OR Apache-2.0 | `c6232dd377dcc64799954cbd3a9bb882e9cdc1308ccd87b1c098f1fb2eaf82a8` |
| `dunce` | 1.0.5 | CC0-1.0 OR MIT-0 OR Apache-2.0 | `92773504d58c093f6de2459af4af33faa518c13451eb8f2b5698ed3d36e7c813` |
| `equivalent` | 1.0.2 | Apache-2.0 OR MIT | `877a4ace8713b0bcf2a4e7eec82529c029f1d0619886d18145fea96c3ffe5c0f` |
| `errno` | 0.3.14 | MIT OR Apache-2.0 | `39cab71617ae0d63f51a36d69f866391735b51691dbda63cf6f96d042b63efeb` |
| `fastrand` | 2.5.0 | Apache-2.0 OR MIT | `da7c62ceae207dd37ea5b845da6a0696c799f85e97da1ab5b7910be3c1c80223` |
| `find-msvc-tools` | 0.1.11 | MIT OR Apache-2.0 | `d45db016d36b838f563236e9193d0ee6ce38f3f68b6c94e914b4929c96bbb890` |
| `form_urlencoded` | 1.2.2 | MIT OR Apache-2.0 | `cb4cb245038516f5f85277875cdaa4f7d2c9a0fa0468de06ed190163b1581fcf` |
| `fs_extra` | 1.3.0 | MIT | `42703706b716c37f96a77aea830392ad231f44c9e9a67872fa5548707e11b11c` |
| `futures` | 0.3.34 | MIT OR Apache-2.0 | `9a31d2a3fbaaeb2af2368bbdd904aa8e812d3c04a1ee10d3171f52d556e5d0a3` |
| `futures-channel` | 0.3.34 | MIT OR Apache-2.0 | `b1f9e3d69d39e4862ffed03ed071a76f9a13ba1d9109d355b0f0aa6b15e393c4` |
| `futures-core` | 0.3.34 | MIT OR Apache-2.0 | `92d699e522242e69e3003b94ecc1f960f3a5e015aa7c5d7486e65ad01dd94f5e` |
| `futures-executor` | 0.3.34 | MIT OR Apache-2.0 | `031b47cf1a3c6cc8bc2fc76cd437f521619387907d469316e7c0bc278f1f5432` |
| `futures-io` | 0.3.34 | MIT OR Apache-2.0 | `53c0fa8157de1303bfffdaa1cc2a673bfffb60102f76b0ef4441659124373fed` |
| `futures-macro` | 0.3.34 | MIT OR Apache-2.0 | `9fb9654ba8355388abeb8dcb4fc62f511300867002afc858860463bdd9fe0c44` |
| `futures-sink` | 0.3.34 | MIT OR Apache-2.0 | `1944426bf7d03f1d14f708785e4b33efd750b36d48a157b836b3efc15ede8e1d` |
| `futures-task` | 0.3.34 | MIT OR Apache-2.0 | `cd417de3d1d015fc3bfd2b1ea46dfc7bab72ef86f1cc7cc9c78e728b34a6d1fd` |
| `futures-util` | 0.3.34 | MIT OR Apache-2.0 | `0d50a92467f8ba5dd6e3ee5d4bd04d73ab2e4e1c44474a0674821dfce14b79bc` |
| `getrandom` | 0.2.17 | MIT OR Apache-2.0 | `ff2abc00be7fca6ebc474524697ae276ad847ad0a6b3faa4bcb027e9a4614ad0` |
| `getrandom` | 0.4.3 | MIT OR Apache-2.0 | `300e883d756b2e4ec94e02791f39b04b522276138852cfc41d9fb7e904106099` |
| `glob` | 0.3.4 | MIT OR Apache-2.0 | `e4eba85ea1d0a966a983acd07deee566e67395d2d96b6fb39e62b5a833f1eb0b` |
| `hashbrown` | 0.17.1 | MIT OR Apache-2.0 | `ed5909b6e89a2db4456e54cd5f673791d7eca6732202bbf2a9cc504fe2f9b84a` |
| `heck` | 0.5.0 | MIT OR Apache-2.0 | `2304e00983f87ffb38b55b444b5e3b60a884b5d30c0fca7d82fe33449bbe55ea` |
| `http` | 1.5.0 | MIT OR Apache-2.0 | `918d3568bebf352712bc2ef3d46a8bcf1a75b373be6539de198e9105cbbf9ce0` |
| `http-body` | 1.1.0 | MIT | `ca2a8f2913ee65f60facd6a5905613afaa448497a0230cc41ce022d93290bc2c` |
| `http-body-util` | 0.1.5 | MIT | `23169fe34a5fbcdd3f3862e78fb9b6fccd5f02a6dc6f732547005d45631ce71c` |
| `httparse` | 1.10.1 | MIT OR Apache-2.0 | `6dbf3de79e51f3d586ab4cb9d5c3e2c14aa28ed23d180cf89b4df0454a69cc87` |
| `hyper` | 1.11.0 | MIT | `d22053281f852e11534f5198498373cbb59295120a20771d90f7ed1897490a72` |
| `hyper-rustls` | 0.27.9 | Apache-2.0 OR ISC OR MIT | `33ca68d021ef39cf6463ab54c1d0f5daf03377b70561305bb89a8f83aab66e0f` |
| `hyper-util` | 0.1.20 | MIT | `96547c2556ec9d12fb1578c4eaf448b04993e7fb79cbaad930a656880a6bdfa0` |
| `iana-time-zone` | 0.1.65 | MIT OR Apache-2.0 | `e31bc9ad994ba00e440a8aa5c9ef0ec67d5cb5e5cb0cc7f8b744a35b389cc470` |
| `iana-time-zone-haiku` | 0.1.2 | MIT OR Apache-2.0 | `f31827a206f56af32e590ba56d5d2d085f558508192593743f16b2306495269f` |
| `icu_collections` | 2.3.0 | Unicode-3.0 | `fa68d21081c4a05d5a901a1c62add574c77048b6a1c67be3b50ce0b60d4ca513` |
| `icu_locale_core` | 2.3.0 | Unicode-3.0 | `d56e28588da92eee5c3201a6eff33fabdd49b62269c8938d4ff050ce4d900deb` |
| `icu_normalizer` | 2.3.0 | Unicode-3.0 | `12f9cf5f235641ed274641dd81c3f28d870e276763d0797aeeab72317b1c646f` |
| `icu_normalizer_data` | 2.3.0 | Unicode-3.0 | `1563da1ed3e0b3bf3d74c9b85917ac9c56464d2f57242270c09c9e752f8021a0` |
| `icu_properties` | 2.3.0 | Unicode-3.0 | `7e7ca276ad3145661a65914e6daf131ca5120cd3dcee8f8f3214b8875184a148` |
| `icu_properties_data` | 2.3.0 | Unicode-3.0 | `e590f038c1464a96894fd6d10127e90a8be4509f56ff7ecef851b15cee0b7caa` |
| `icu_provider` | 2.3.0 | Unicode-3.0 | `92a7ed671a6aad807a8651a2e1782a6598fda9ce5185dd8158549e95a91c6428` |
| `idna` | 1.1.0 | MIT OR Apache-2.0 | `3b0875f23caa03898994f6ddc501886a45c7d3d62d04d2d90788d47be1b1e4de` |
| `idna_adapter` | 1.2.2 | Apache-2.0 OR MIT | `cb68373c0d6620ef8105e855e7745e18b0d00d3bdb07fb532e434244cdb9a714` |
| `indexmap` | 2.14.0 | Apache-2.0 OR MIT | `d466e9454f08e4a911e14806c24e16fba1b4c121d1ea474396f396069cf949d9` |
| `ipnet` | 2.12.1 | MIT OR Apache-2.0 | `6a756c3fac73139e83f14c2d742155dd2b78d3ee56597b419a0579b7bdd6dd78` |
| `is_terminal_polyfill` | 1.70.2 | MIT OR Apache-2.0 | `a6cb138bb79a146c1bd460005623e142ef0181e3d0219cb493e02f7d08a35695` |
| `itoa` | 1.0.18 | MIT OR Apache-2.0 | `8f42a60cbdf9a97f5d2305f08a87dc4e09308d1276d28c869c684d7777685682` |
| `jni` | 0.22.4 | MIT OR Apache-2.0 | `5efd9a482cf3a427f00d6b35f14332adc7902ce91efb778580e180ff90fa3498` |
| `jni-macros` | 0.22.4 | MIT OR Apache-2.0 | `a00109accc170f0bdb141fed3e393c565b6f5e072365c3bd58f5b062591560a3` |
| `jni-sys` | 0.4.1 | MIT OR Apache-2.0 | `c6377a88cb3910bee9b0fa88d4f42e1d2da8e79915598f65fb0c7ee14c878af2` |
| `jni-sys-macros` | 0.4.1 | MIT OR Apache-2.0 | `38c0b942f458fe50cdac086d2f946512305e5631e720728f2a61aabcd47a6264` |
| `jobserver` | 0.1.35 | MIT OR Apache-2.0 | `1c00acbd29eabad4a2392fa0e921c874934dbbf4194312ad20f04a0ed67a3cb3` |
| `js-sys` | 0.3.104 | MIT OR Apache-2.0 | `0e0c1080212aad755ea003d18543e8768dd432c48819efd73a7bf1e39b7a5a3a` |
| `libc` | 0.2.189 | MIT OR Apache-2.0 | `3eaf3ede3fee6db1a4c2ee091bf8a8b4dccdc6d17f656fb07896ee72867612f2` |
| `linux-raw-sys` | 0.12.1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | `32a66949e030da00e8c7d4434b251670a91556f4144941d37452769c25d58a53` |
| `litemap` | 0.8.3 | Unicode-3.0 | `47d9d19d1d6efa0109d2f65ff4c85cddd50bd572e5a00127ab10987290bcefae` |
| `log` | 0.4.33 | MIT OR Apache-2.0 | `0ceec5bc11778974d1bcb055b18002eba7f4b3518b6a0081b3af5f21666da9ad` |
| `lru-slab` | 0.1.2 | MIT OR Apache-2.0 OR Zlib | `112b39cec0b298b6c1999fee3e31427f74f676e4cb9879ed1a121b43661a4154` |
| `ma` | 0.1.0 | NOASSERTION | `—` |
| `memchr` | 2.8.3 | Unlicense OR MIT | `cf8baf1c55e62ffcace7a9f06f4bd9cd3f0c4beb022d3b367256b91b87513d98` |
| `mio` | 1.2.2 | MIT | `30d65c71f1ce40ab09135ce117d742b9f8a19ff91a41a8b57ed50bc2de59c427` |
| `nix` | 0.31.3 | MIT | `cf20d2fde8ff38632c426f1165ed7436270b44f199fc55284c38276f9db47c3d` |
| `num-traits` | 0.2.19 | MIT OR Apache-2.0 | `071dfc062690e90b734c0b2273ce72ad0ffa95f0c74596bc250dcfd960262841` |
| `once_cell` | 1.21.4 | MIT OR Apache-2.0 | `9f7c3e4beb33f85d45ae3e3a1792185706c8e16d043238c593331cc7cd313b50` |
| `once_cell_polyfill` | 1.70.2 | MIT OR Apache-2.0 | `384b8ab6d37215f3c5301a95a4accb5d64aa607f1fcb26a11b5303878451b4fe` |
| `openssl-probe` | 0.2.1 | MIT OR Apache-2.0 | `7c87def4c32ab89d880effc9e097653c8da5d6ef28e6b539d313baaacfbafcbe` |
| `percent-encoding` | 2.3.2 | MIT OR Apache-2.0 | `9b4f627cb1b25917193a259e49bdad08f671f8d9708acfd5fe0a8c1455d87220` |
| `pin-project-lite` | 0.2.17 | Apache-2.0 OR MIT | `a89322df9ebe1c1578d689c92318e070967d1042b512afbe49518723f4e6d5cd` |
| `pkg-config` | 0.3.33 | MIT OR Apache-2.0 | `19f132c84eca552bf34cab8ec81f1c1dcc229b811638f9d283dceabe58c5569e` |
| `potential_utf` | 0.1.6 | Unicode-3.0 | `d83eb9bc6d8e5cf568e7a1101d60ee05e81ed50ea106026f3d18deeb046d7661` |
| `proc-macro2` | 1.0.107 | MIT OR Apache-2.0 | `985e7ec9bb745e6ce6535b544d84d6cd6f7ad8bd711c398938ae983b91a766d9` |
| `process-wrap` | 9.1.0 | Apache-2.0 OR MIT | `2e842efad9119158434d193c6682e2ebee4b44d6ad801d7b349623b3f57cdf55` |
| `quinn` | 0.11.11 | MIT OR Apache-2.0 | `0c1a41e437b6bbd489372cd4971de128e85c855f56c57f283d20ff016cf7c0a8` |
| `quinn-proto` | 0.11.17 | MIT OR Apache-2.0 | `04759210543be93709136e28212294a659ef5001836ff4eab4d663e4529bba83` |
| `quinn-udp` | 0.5.15 | MIT OR Apache-2.0 | `35a133f956daabe89a61a685c2649f13d82d5aa4bd5d12d1277e1072a21c0694` |
| `quote` | 1.0.47 | MIT OR Apache-2.0 | `1fbf4db142a473a8d80c26bbf18454ed458bf8d26c8219c331daecfdbd079001` |
| `r-efi` | 6.0.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later | `f8dcc9c7d52a811697d2151c701e0d08956f92b0e24136cf4cf27b57a6a0d9bf` |
| `rand` | 0.10.2 | MIT OR Apache-2.0 | `c7f5fa3a058cd35567ef9bfa5e75732bee0f9e4c55fa90477bef2dfcdbc4be80` |
| `rand_core` | 0.10.1 | MIT OR Apache-2.0 | `63b8176103e19a2643978565ca18b50549f6101881c443590420e4dc998a3c69` |
| `rand_pcg` | 0.10.2 | MIT OR Apache-2.0 | `caa0f4137e1c0a72f4c651489402276c8e8e1cf081f3b0ba156d2cbeef09e86a` |
| `reqwest` | 0.12.28 | MIT OR Apache-2.0 | `eddd3ca559203180a307f12d114c268abf583f59b03cb906fd0b3ff8646c1147` |
| `reqwest` | 0.13.4 | MIT OR Apache-2.0 | `219c5811de6525e5416c7d5d53bb656d3afdbc6c5af816e0802bcfa42dbdc1c3` |
| `ring` | 0.17.14 | Apache-2.0 AND ISC | `a4689e6c2294d81e88dc6261c768b63bc4fcdb852be6d1352498b114f61383b7` |
| `rmcp` | 3.1.4 | Apache-2.0 | `1a15bc53261a9dc37e105df006e4656c598379a8f9581f8950debb130f27a7cf` |
| `rustc-hash` | 2.1.3 | Apache-2.0 OR MIT | `6b1e7f9a428571be2dc5bc0505c13fb6bf936822b894ec87abf8a08a4e51742d` |
| `rustc_version` | 0.4.1 | MIT OR Apache-2.0 | `cfcb3a22ef46e85b45de6ee7e79d063319ebb6594faafcf1c225ea92ab6e9b92` |
| `rustix` | 1.1.4 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | `b6fe4565b9518b83ef4f91bb47ce29620ca828bd32cb7e408f0062e9930ba190` |
| `rustls` | 0.23.43 | Apache-2.0 OR ISC OR MIT | `0283386ce02abc0151e1761d08802dfe86c173b0b494af5cbc086574e453da06` |
| `rustls-native-certs` | 0.8.4 | Apache-2.0 OR ISC OR MIT | `dab5152771c58876a2146916e53e35057e1a4dfa2b9df0f0305b07f611fdea4d` |
| `rustls-pki-types` | 1.15.1 | MIT OR Apache-2.0 | `2f4925028c7eb5d1fcdaf196971378ed9d2c1c4efc7dc5d011256f76c99c0a96` |
| `rustls-platform-verifier` | 0.7.0 | MIT OR Apache-2.0 | `26d1e2536ce4f35f4846aa13bff16bd0ff40157cdb14cc056c7b14ba41233ba0` |
| `rustls-platform-verifier-android` | 0.1.1 | MIT OR Apache-2.0 | `f87165f0995f63a9fbeea62b64d10b4d9d8e78ec6d7d51fb2125fda7bb36788f` |
| `rustls-webpki` | 0.103.14 | ISC | `0527518605e68109d875e248ea259b6758801cf165e4b2c2733ae3b51f12535a` |
| `rustversion` | 1.0.23 | MIT OR Apache-2.0 | `cf54715a573b99ac80df0bc206da022bcd442c974952c7b9720069370852e21f` |
| `ryu` | 1.0.23 | Apache-2.0 OR BSL-1.0 | `9774ba4a74de5f7b1c1451ed6cd5285a32eddb5cccb8cc655a4e50009e06477f` |
| `same-file` | 1.0.6 | Unlicense/MIT | `93fc1dc3aaa9bfed95e02e6eadabb4baf7e3078b0bd1b4d7b6b0b68378900502` |
| `schannel` | 0.1.29 | MIT | `91c1b7e4904c873ef0710c1f407dde2e6287de2bebc1bbbf7d430bb7cbffd939` |
| `security-framework` | 3.7.0 | MIT OR Apache-2.0 | `b7f4bc775c73d9a02cde8bf7b2ec4c9d12743edf609006c7facc23998404cd1d` |
| `security-framework-sys` | 2.17.0 | MIT OR Apache-2.0 | `6ce2691df843ecc5d231c0b14ece2acc3efb62c0a398c7e1d875f3983ce020e3` |
| `semver` | 1.0.28 | MIT OR Apache-2.0 | `8a7852d02fc848982e0c167ef163aaff9cd91dc640ba85e263cb1ce46fae51cd` |
| `serde` | 1.0.229 | MIT OR Apache-2.0 | `4148590afebada386688f18773da617792bf2ef03ffc1e4cbd2b1d45b023e0ba` |
| `serde_core` | 1.0.229 | MIT OR Apache-2.0 | `67dca2c9c51e58a4791a4b1ed58308b39c64224d349a935ab5039aa360942a48` |
| `serde_derive` | 1.0.229 | MIT OR Apache-2.0 | `e7a5d71263a5a7d47b41f6b3f06ba276f10cc18b0931f1799f710578e2309348` |
| `serde_json` | 1.0.151 | MIT OR Apache-2.0 | `c841b55ecdae098c80dcae9cf767f6f8a0c2cdb3416bbef72181df4d0fe73f14` |
| `serde_spanned` | 0.6.9 | MIT OR Apache-2.0 | `bf41e0cfaf7226dca15e8197172c295a782857fcb97fad1808a166870dee75a3` |
| `serde_urlencoded` | 0.7.1 | MIT/Apache-2.0 | `d3491c14715ca2294c4d6a88f15e84739788c1d030eed8c110436aafdaa2f3fd` |
| `shlex` | 2.0.1 | MIT OR Apache-2.0 | `f8fadd59c855ef2080decdef8ff161eb6661b86933c9d82e5ba29dc602a55aba` |
| `signal-hook-registry` | 1.4.8 | MIT OR Apache-2.0 | `c4db69cba1110affc0e9f7bcd48bbf87b3f4fc7c61fc9155afd4c469eb3d6c1b` |
| `simd_cesu8` | 1.2.0 | Apache-2.0 OR MIT | `11031e251abf8611c80f460e19dbdeb54a66db918e49c65a7065b46ac7aec520` |
| `simdutf8` | 0.1.5 | MIT OR Apache-2.0 | `e3a9fe34e3e7a50316060351f37187a3f546bce95496156754b601a5fa71b76e` |
| `slab` | 0.4.12 | MIT | `0c790de23124f9ab44544d7ac05d60440adc586479ce501c1d6d7da3cd8c9cf5` |
| `smallvec` | 1.15.2 | MIT OR Apache-2.0 | `8ed6a63f02c8539c91a8685a86f4099661ba3da017932f6ebbea6de3f0fa7c90` |
| `socket2` | 0.6.5 | MIT OR Apache-2.0 | `c3d1e2c7f27f8d4cb10542a02c49005dbd6e93095799d6f3be745fae9f8fedd4` |
| `sse-stream` | 0.2.4 | MIT OR Apache-2.0 | `39f24a9b78c40b90817bbcd1821c74ddfd74916aadd29403d001532a9195532d` |
| `stable_deref_trait` | 1.2.1 | MIT OR Apache-2.0 | `6ce2be8dc25455e1f91df71bfa12ad37d7af1092ae736f3a6cd0e37bc7810596` |
| `strsim` | 0.11.1 | MIT | `7da8b5736845d9f2fcb837ea5d9e2628564b3b043a70948a3f0b778838c5fb4f` |
| `subtle` | 2.6.1 | BSD-3-Clause | `13c2bddecc57b384dee18652358fb23172facb8a2c51ccc10d74c157bdea3292` |
| `syn` | 2.0.119 | MIT OR Apache-2.0 | `872831b642d1a07999a962a351ed35b955ea2cfc8f3862091e2a240a84f17297` |
| `syn` | 3.0.3 | MIT OR Apache-2.0 | `53e9bae58849f64dfa4f5d5ae372c8341f7305f82a3868709269343628b659a3` |
| `sync_wrapper` | 1.0.2 | Apache-2.0 | `0bf256ce5efdfa370213c1dabab5935a12e49f2c58d15e9eac2870d3b4f27263` |
| `synstructure` | 0.13.2 | MIT | `728a70f3dbaf5bab7f0c4b1ac8d7ae5ea60a4b5549c8a5914361c99147a709d2` |
| `tempfile` | 3.27.0 | MIT OR Apache-2.0 | `32497e9a4c7b38532efcdebeef879707aa9f794296a4f0244f6f69e9bc8574bd` |
| `thiserror` | 2.0.20 | MIT OR Apache-2.0 | `ec86235f5fcc2a73650310756d2ac5b138a5780bbbdfae3eeccec992c435ba4f` |
| `thiserror-impl` | 2.0.20 | MIT OR Apache-2.0 | `bc04cd3e1236dd4a98afca4569f2deb3f120e5422a4023be2cb683f8486292af` |
| `tinystr` | 0.8.4 | Unicode-3.0 | `b1e27c91459209c2986af3dcf603a5a74a4368754ce37414f59acc971167f643` |
| `tinyvec` | 1.12.0 | Zlib OR Apache-2.0 OR MIT | `bb4ebadaa0af04fab11ae01eb5f9fdb5f9c5b875506e210e71c07873528baa7f` |
| `tinyvec_macros` | 0.1.1 | MIT OR Apache-2.0 OR Zlib | `1f3ccbac311fea05f86f61904b462b55fb3df8837a366dfc601a0161d0532f20` |
| `tokio` | 1.53.1 | MIT | `202caea871b69668250d242070849eb495be178ed697a3e98aebce5bc81a0bed` |
| `tokio-macros` | 2.7.2 | MIT | `78773a2a397f451582ce068015985c33193cf6dea8b74d2a639fe457b2f07b0e` |
| `tokio-rustls` | 0.26.4 | MIT OR Apache-2.0 | `1729aa945f29d91ba541258c8df89027d5792d85a8841fb65e8bf0f4ede4ef61` |
| `tokio-stream` | 0.1.18 | MIT | `32da49809aab5c3bc678af03902d4ccddea2a87d028d86392a4b1560c6906c70` |
| `tokio-util` | 0.7.19 | MIT | `494815d09bf52b5548659851081238f0ca39ff638363907596da739561c62c52` |
| `toml` | 0.8.23 | MIT OR Apache-2.0 | `dc1beb996b9d83529a9e75c17a1686767d148d70663143c7854d8b4a09ced362` |
| `toml_datetime` | 0.6.11 | MIT OR Apache-2.0 | `22cddaf88f4fbc13c51aebbf5f8eceb5c7c5a9da2ac40a13519eb5b0a0e8f11c` |
| `toml_edit` | 0.22.27 | MIT OR Apache-2.0 | `41fe8c660ae4257887cf66394862d21dbca4a6ddd26f04a3560410406a2f819a` |
| `toml_write` | 0.1.2 | MIT OR Apache-2.0 | `5d99f8c9a7727884afe522e9bd5edbfc91a3312b36a77b5fb8926e4c31a41801` |
| `tower` | 0.5.3 | MIT | `ebe5ef63511595f1344e2d5cfa636d973292adc0eec1f0ad45fae9f0851ab1d4` |
| `tower-http` | 0.6.11 | MIT | `4cfcf7e2740e6fc6d4d688b4ef00650406bb94adf4731e43c096c3a19fe40840` |
| `tower-layer` | 0.3.3 | MIT | `121c2a6cda46980bb0fcd1647ffaf6cd3fc79a013de288782836f6df9c48780e` |
| `tower-service` | 0.3.3 | MIT | `8df9b6e13f2d32c91b9bd719c00d1958837bc7dec474d94952798cc8e69eeec3` |
| `tracing` | 0.1.44 | MIT | `63e71662fa4b2a2c3a26f570f037eb95bb1f85397f3cd8076caed2f026a6d100` |
| `tracing-attributes` | 0.1.31 | MIT | `7490cfa5ec963746568740651ac6781f701c9c5ea257c58e057f3ba8cf69e8da` |
| `tracing-core` | 0.1.36 | MIT | `db97caf9d906fbde555dd62fa95ddba9eecfd14cb388e4f491a66d74cd5fb79a` |
| `try-lock` | 0.2.5 | MIT | `e421abadd41a4225275504ea4d6566923418b7f05506fbc9c0fe86ba7396114b` |
| `unicode-ident` | 1.0.24 | (MIT OR Apache-2.0) AND Unicode-3.0 | `e6e4313cd5fcd3dad5cafa179702e2b244f760991f45397d14d4ebf38247da75` |
| `untrusted` | 0.9.0 | ISC | `8ecb6da28b8a351d773b68d5825ac39017e680750f980f3a1a85cd8dd28a47c1` |
| `url` | 2.5.8 | MIT OR Apache-2.0 | `ff67a8a4397373c3ef660812acab3268222035010ab8680ec4215f38ba3d0eed` |
| `utf8_iter` | 1.0.4 | Apache-2.0 OR MIT | `b6c140620e7ffbb22c2dee59cafe6084a59b5ffc27a8859a5f0d494b5d52b6be` |
| `utf8parse` | 0.2.2 | Apache-2.0 OR MIT | `06abde3611657adf66d383f00b093d7faecc7fa57071cce2578660c9f1010821` |
| `walkdir` | 2.5.0 | Unlicense/MIT | `29790946404f91d9c5d06f9874efddea1dc06c5efe94541a7d6863108e3a5e4b` |
| `want` | 0.3.1 | MIT | `bfa7760aed19e106de2c7c0b581b509f2f25d3dacaf737cb82ac61bc6d760b0e` |
| `wasi` | 0.11.1+wasi-snapshot-preview1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | `ccf3ec651a847eb01de73ccad15eb7d99f80485de043efb2f370cd654f4ea44b` |
| `wasm-bindgen` | 0.2.127 | MIT OR Apache-2.0 | `1b70935747edd64d89de3efa29d73789b806c15798f8e7dca4d8ac356b50ce70` |
| `wasm-bindgen-futures` | 0.4.77 | MIT OR Apache-2.0 | `6b7777d5cc23d0e91404e53ce2d5e8ec7acae3026b16233dba62cd3246457950` |
| `wasm-bindgen-macro` | 0.2.127 | MIT OR Apache-2.0 | `77775f8f3f7217702089053b94958f8f54061a3f663417df76e19cbdcca29bc1` |
| `wasm-bindgen-macro-support` | 0.2.127 | MIT OR Apache-2.0 | `e11d33f857dc2fb11b8bc75aee111aa9cbeb12cd9f25efd3d4c2a3dd4e235284` |
| `wasm-bindgen-shared` | 0.2.127 | MIT OR Apache-2.0 | `7ef64dbcc55df09c7e5a46182d181c2cfa3e925f3da937ea764728b4bbb9dcbf` |
| `wasm-streams` | 0.4.2 | MIT OR Apache-2.0 | `15053d8d85c7eccdbefef60f06769760a563c7f0a9d6902a13d35c7800b0ad65` |
| `wasm-streams` | 0.5.0 | MIT OR Apache-2.0 | `9d1ec4f6517c9e11ae630e200b2b65d193279042e28edd4a2cda233e46670bbb` |
| `web-sys` | 0.3.104 | MIT OR Apache-2.0 | `c435338968042f4f59a557f690a253676d47ce13ceb55d70100e7facf6620a30` |
| `web-time` | 1.1.0 | MIT OR Apache-2.0 | `5a6580f308b1fad9207618087a65c04e7a10bc77e02c8e84e9b00dd4b12fa0bb` |
| `webpki-root-certs` | 1.0.9 | CDLA-Permissive-2.0 | `b96554aa2acc8ccdb7e1c9a58a7a68dd5d13bccc69cd124cb09406db612a1c9b` |
| `webpki-roots` | 1.0.9 | CDLA-Permissive-2.0 | `7dcd9d09a39985f5344844e66b0c530a33843579125f23e21e9f0f220850f22a` |
| `which` | 8.0.5 | MIT | `8f3ef584124b911bcc3875c2f1472e80f24361ceb789bd1c62b3e9a3df9ff43c` |
| `winapi-util` | 0.1.11 | Unlicense OR MIT | `c2a7b1c03c876122aa43f3020e6c3c3ee5c05081c9a00739faf7503aeba10d22` |
| `windows` | 0.62.2 | MIT OR Apache-2.0 | `527fadee13e0c05939a6a05d5bd6eec6cd2e3dbd648b9f8e447c6518133d8580` |
| `windows-collections` | 0.3.2 | MIT OR Apache-2.0 | `23b2d95af1a8a14a3c7367e1ed4fc9c20e0a26e79551b1454d72583c97cc6610` |
| `windows-core` | 0.62.2 | MIT OR Apache-2.0 | `b8e83a14d34d0623b51dce9581199302a221863196a1dde71a7663a4c2be9deb` |
| `windows-future` | 0.3.2 | MIT OR Apache-2.0 | `e1d6f90251fe18a279739e78025bd6ddc52a7e22f921070ccdc67dde84c605cb` |
| `windows-implement` | 0.60.2 | MIT OR Apache-2.0 | `053e2e040ab57b9dc951b72c264860db7eb3b0200ba345b4e4c3b14f67855ddf` |
| `windows-interface` | 0.59.3 | MIT OR Apache-2.0 | `3f316c4a2570ba26bbec722032c4099d8c8bc095efccdc15688708623367e358` |
| `windows-link` | 0.2.1 | MIT OR Apache-2.0 | `f0805222e57f7521d6a62e36fa9163bc891acd422f971defe97d64e70d0a4fe5` |
| `windows-numerics` | 0.3.1 | MIT OR Apache-2.0 | `6e2e40844ac143cdb44aead537bbf727de9b044e107a0f1220392177d15b0f26` |
| `windows-result` | 0.4.1 | MIT OR Apache-2.0 | `7781fa89eaf60850ac3d2da7af8e5242a5ea78d1a11c49bf2910bb5a73853eb5` |
| `windows-strings` | 0.5.1 | MIT OR Apache-2.0 | `7837d08f69c77cf6b07689544538e017c1bfcf57e34b4c0ff58e6c2cd3b37091` |
| `windows-sys` | 0.52.0 | MIT OR Apache-2.0 | `282be5f36a8ce781fad8c8ae18fa3f9beff57ec1b52cb3de0789201425d9a33d` |
| `windows-sys` | 0.61.2 | MIT OR Apache-2.0 | `ae137229bcbd6cdf0f7b80a31df61766145077ddf49416a728b02cb3921ff3fc` |
| `windows-targets` | 0.52.6 | MIT OR Apache-2.0 | `9b724f72796e036ab90c1021d4780d4d3d648aca59e491e6b98e725b84e99973` |
| `windows-threading` | 0.2.1 | MIT OR Apache-2.0 | `3949bd5b99cafdf1c7ca86b43ca564028dfe27d66958f2470940f73d86d75b37` |
| `windows_aarch64_gnullvm` | 0.52.6 | MIT OR Apache-2.0 | `32a4622180e7a0ec044bb555404c800bc9fd9ec262ec147edd5989ccd0c02cd3` |
| `windows_aarch64_msvc` | 0.52.6 | MIT OR Apache-2.0 | `09ec2a7bb152e2252b53fa7803150007879548bc709c039df7627cabbd05d469` |
| `windows_i686_gnu` | 0.52.6 | MIT OR Apache-2.0 | `8e9b5ad5ab802e97eb8e295ac6720e509ee4c243f69d781394014ebfe8bbfa0b` |
| `windows_i686_gnullvm` | 0.52.6 | MIT OR Apache-2.0 | `0eee52d38c090b3caa76c563b86c3a4bd71ef1a819287c19d586d7334ae8ed66` |
| `windows_i686_msvc` | 0.52.6 | MIT OR Apache-2.0 | `240948bc05c5e7c6dabba28bf89d89ffce3e303022809e73deaefe4f6ec56c66` |
| `windows_x86_64_gnu` | 0.52.6 | MIT OR Apache-2.0 | `147a5c80aabfbf0c7d901cb5895d1de30ef2907eb21fbbab29ca94c5b08b1a78` |
| `windows_x86_64_gnullvm` | 0.52.6 | MIT OR Apache-2.0 | `24d5b23dc417412679681396f2b49f3de8c1473deb516bd34410872eff51ed0d` |
| `windows_x86_64_msvc` | 0.52.6 | MIT OR Apache-2.0 | `589f6da84c646204747d1270a2a5661ea66ed1cced2631d546fdfb155959f9ec` |
| `winnow` | 0.7.15 | MIT | `df79d97927682d2fd8adb29682d1140b343be4ac0f08fd68b7765d9c059d3945` |
| `writeable` | 0.6.4 | Unicode-3.0 | `3ad82d2a33cdc9674dc7465672f271e096168fcdbe0f799d9e6db8c5892679dc` |
| `yoke` | 0.8.3 | Unicode-3.0 | `709fe23a0424b6a435d82152b1bd3fdfb0833487d5fa90d05d42762a9891fef5` |
| `yoke-derive` | 0.8.2 | Unicode-3.0 | `de844c262c8848816172cef550288e7dc6c7b7814b4ee56b3e1553f275f1858e` |
| `zerofrom` | 0.1.8 | Unicode-3.0 | `0ec05a11813ea801ff6d75110ad09cd0824ddba17dfe17128ea0d5f68e6c5272` |
| `zerofrom-derive` | 0.1.7 | Unicode-3.0 | `11532158c46691caf0f2593ea8358fed6bbf68a0315e80aae9bd41fbade684a1` |
| `zeroize` | 1.9.0 | Apache-2.0 OR MIT | `e13c156562582aa81c60cb29407084cdb54c4164760106ab78e6c5b0858cf64e` |
| `zerotrie` | 0.2.5 | Unicode-3.0 | `4ea269c3bd32f0a32c321907a2ae912ba6f4649bb0fc764a15627e99a7095a3f` |
| `zerovec` | 0.11.8 | Unicode-3.0 | `bb0464e17806c1d976d5cba29399c7f08e516e279e2ba493f63123b5fca67dd8` |
| `zerovec-derive` | 0.11.5 | Unicode-3.0 | `9f212a141d820099d57ffafb9569be9617a6f27d3dc881fbee8fb56642f917a9` |
| `zmij` | 1.0.23 | MIT | `29666d0abbfad1e3dc4dcf6144730dd3a3ab225bbbdac83319345b1b44ccfc1b` |
