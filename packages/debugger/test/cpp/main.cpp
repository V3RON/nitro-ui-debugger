#include "support.hpp"

int main() {
  for (const auto& testCase : test::cases()) {
    std::fprintf(stderr, "  %s\n", testCase.name);
    testCase.run();
  }
  std::fprintf(stderr, "%zu tests passed\n", test::cases().size());
  return 0;
}
