# Test harness: the real plugin sources compiled against shims of FPP's plugin
# headers, plus a simulated show.  No external dependencies.
#   make            -> fpp-sim       (FPP 10+/master plugin API shape)
#   make fpp-sim-9  -> fpp-sim-9     (FPP 9.x plugin API shape)
CXX ?= g++
CXXFLAGS ?= -std=c++17 -O2 -g -Wall -Wextra -Wno-unused-parameter
INC = -Ishim -I../src
SRCS = fpp-sim.cpp ../src/FPPPhoneSync.cpp ../src/SyncCore.cpp ../src/MiniServer.cpp
DEPS = $(SRCS) $(wildcard ../src/*.h) $(wildcard shim/*.h)

all: fpp-sim fpp-sim-9

fpp-sim: $(DEPS)
	$(CXX) $(CXXFLAGS) $(INC) $(SRCS) -o $@ -lpthread

fpp-sim-9: $(DEPS)
	$(CXX) $(CXXFLAGS) -DSHIM_FPP9 $(INC) $(SRCS) -o $@ -lpthread

clean:
	rm -f fpp-sim fpp-sim-9
