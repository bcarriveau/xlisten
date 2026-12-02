# Standalone server (Home Assistant add-on, any Linux).  No dependencies.
CXX ?= g++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -Wno-unused-parameter
SRCS = phonesync-server.cpp ../src/SyncCore.cpp ../src/MiniServer.cpp
phonesync-server: $(SRCS) $(wildcard ../src/*.h)
	$(CXX) $(CXXFLAGS) -I../src $(SRCS) -o $@ -lpthread
clean:
	rm -f phonesync-server
